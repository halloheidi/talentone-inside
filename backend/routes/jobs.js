import { Router } from 'express';
import { supabase } from '../supabase.js';
import { callClaudeWithRetry, parseJsonContent } from '../claude.js';
import { extractFromUrl, extractFromFile, toJob } from '../extractor.js';
import { erzeugeVorschlag, speichereVorschlag } from '../neukunden-vorschlag.js';
import { sendUploadAnfrage, sendFormularEinladung } from '../mail.js';
import { notifyKunde } from '../close.js';
import { randomUUID } from 'node:crypto';
import { getPublicBaseUrl } from '../branding.js';
import { VORQUAL_STANDARD, effektiveVorqualFelder } from '../vorqualifizierung.js';
import { syncKriterienMitFeldern, normalizeKriterien, normalizeKriterienStruktur, prepareKriterienStrukturWrite, diffKriterienStruktur, kriterienErfuellt } from '../kriterien.js';
import { computeAutoTabStatus, effectiveTabStatus } from '../tab-status.js';
import { metaMetrikenFuerProjekt } from '../meta-metriken.js';
import { laufzeitStatus } from '../laufzeit.js';
import { offeneProjekte, uebernimmFreiesProjekt, PLATZHALTER_PROJEKT } from '../projekt-zuordnung.js';
import { invalidateKanban } from '../kanban-cache.js';
import { anzahlPersonen, personenGruppen } from '../dubletten.js';
import { BEARB_RANK, deriveBearbeitung } from '../bewerber-bearbeitung.js';
import { uploadBuffer } from '../storage.js';
import { makeTransparent } from '../logo.js';
import { suggestPixel } from '../pixel-mapping.js';
import { trackingFuerJob } from '../meta-tracking.js';

const router = Router();

// Neue Stelle beim Anlegen mit einem Meta-Pixel vorbelegen (Gewerk-Vorschlag,
// sonst Fallback-Pixel). Best-effort: schlägt es fehl, bleibt pixel_id NULL.
// Bestehende Stellen werden NIE automatisch umgehängt (nur Hinweis in der UI).
async function prefillPixelFuerJob(job, kunde) {
  try {
    if (!job || job.pixel_id) return;
    const { data: pixel = [] } = await supabase.from('talentone_pixel').select('*');
    if (!pixel.length) return;
    const { vorschlag } = suggestPixel({ stelle: job.stelle, branche: kunde?.branche }, pixel);
    if (!vorschlag) return;
    await supabase.from('talentone_jobs').update({ pixel_id: vorschlag.id }).eq('id', job.id);
    job.pixel_id = vorschlag.id;
  } catch (e) { console.warn('[prefillPixelFuerJob]', e.message); }
}

// POST /api/jobs/:id/anonym/logo  body: { base64, filename? }
// Lädt ein Logo für die NEUTRALE Identität einer anonymen Stelle in einen EIGENEN Pfad hoch
// (nicht talentone_kunden.logo_url). Liefert logo_url + logo_transparent_url; die Frontend-UI
// speichert sie ins job.anonym-Objekt per PATCH.
router.post('/:id/anonym/logo', async (req, res) => {
  try {
    const { base64 } = req.body || {};
    if (!base64) return res.status(400).json({ error: 'base64 fehlt.' });
    const buf = Buffer.from(String(base64).replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (!buf.length) return res.status(400).json({ error: 'Bild leer.' });
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const logo_url = await uploadBuffer({
      bucket: 'talentone-logos', path: `anonym/${req.params.id}/${stamp}.png`,
      buffer: buf, contentType: 'image/png',
    });
    let logo_transparent_url = null;
    try {
      const trans = await makeTransparent(buf);
      logo_transparent_url = await uploadBuffer({
        bucket: 'talentone-logos', path: `anonym/${req.params.id}/${stamp}-transparent.png`,
        buffer: trans, contentType: 'image/png',
      });
    } catch (e) { console.warn('[anonym-logo] transparent skip:', e.message); }
    res.json({ logo_url, logo_transparent_url });
  } catch (err) {
    console.error('[anonym-logo]', err);
    res.status(500).json({ error: err.message });
  }
});

/* Umbau „Projekt in die Stelle": jede Stelle hat genau ein verknüpftes Projekt.
   Idempotent: projekt_id gesetzt → laden; sonst bestehendes (kunde_id, stelle) teilen;
   sonst freies Projekt des Kunden (mit Angebot, sonst Platzhalter) nehmen;
   sonst neu anlegen (status 'vorbereitung', vertragsmodell leer) + verknüpfen. */
async function ensureProjektFuerJob(job) {
  if (!job?.kunde_id) return null;
  if (job.projekt_id) {
    const { data } = await supabase.from('talentone_projekte').select('*').eq('id', job.projekt_id).maybeSingle();
    if (data) return data;
  }
  const stelle = (job.stelle || '').trim();
  if (stelle) {
    const { data: ex } = await supabase.from('talentone_projekte').select('*')
      .eq('kunde_id', job.kunde_id).eq('projekt', stelle).order('created_at', { ascending: true }).limit(1).maybeSingle();
    if (ex) { await supabase.from('talentone_jobs').update({ projekt_id: ex.id }).eq('id', job.id); return ex; }
  }
  try {
    const frei = await uebernimmFreiesProjekt(job);
    if (frei) { invalidateKanban(); return frei; }
  } catch (e) { console.warn('[ensureProjektFuerJob]', e.message); return null; }
  const { data: kunde } = await supabase.from('talentone_kunden')
    .select('id, firmenname, email, agentur, close_lead_id').eq('id', job.kunde_id).maybeSingle();
  const finalAgentur = kunde?.agentur === 'nowagwirth' ? 'nowagwirth' : 'talentone';
  const istNeu = job.projekttyp === 'neukundengewinnung';
  const { data: created, error } = await supabase.from('talentone_projekte').insert({
    projekt: stelle || kunde?.firmenname || 'Neue Stelle',
    kunde: kunde?.firmenname || kunde?.email || null,
    kunde_id: job.kunde_id,
    status: 'vorbereitung',
    agentur: finalAgentur,
    projektart: istNeu ? 'Neukundengewinnung' : (finalAgentur === 'talentone' ? 'TalentOne - Mitarbeitergewinnung' : 'Mitarbeitergewinnung'),
    gesuchte_positionen: stelle || null,
    standorte: job.region || null,
    email: kunde?.email || null,
    close_lead_id: kunde?.close_lead_id || null,
    updated_at: new Date().toISOString(),
  }).select().single();
  if (error) { console.warn('[ensureProjektFuerJob]', error.message); return null; }
  await supabase.from('talentone_jobs').update({ projekt_id: created.id }).eq('id', job.id);
  invalidateKanban();
  return created;
}

// GET /api/jobs?kunde_id=...
router.get('/', async (req, res) => {
  let q = supabase.from('talentone_jobs').select('*').order('created_at', { ascending: false });
  if (req.query.kunde_id) q = q.eq('kunde_id', req.query.kunde_id);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  res.json({ jobs: data });
});

router.get('/:id', async (req, res) => {
  const { data, error } = await supabase
    .from('talentone_jobs')
    .select('*')
    .eq('id', req.params.id)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Job nicht gefunden.' });
  // Verknüpftes Projekt (Migration 066) additiv mitliefern — für Werbekosten-Badge,
  // Projekt-Link und Kommentar-Bereich im Job-Detail.
  let projekt = null, meta = null, laufzeit = null, geteilt_mit = [];
  // Umbau: fehlt die Projekt-Verknüpfung, sofort nachziehen (jede Stelle hat ein Projekt).
  if (!data.projekt_id && data.kunde_id) {
    const p = await ensureProjektFuerJob(data);
    if (p) data.projekt_id = p.id;
  }
  if (data.projekt_id) {
    projekt = (await supabase.from('talentone_projekte')
      .select('*').eq('id', data.projekt_id).maybeSingle()).data || null;
    // Kompakte Meta-Kennzahlen fürs Job-Kopf (null wenn keine Meta-Verknüpfung → „—").
    try { meta = await metaMetrikenFuerProjekt(data.projekt_id); } catch (e) { console.warn('[jobs] meta-metriken:', e.message); }
    if (projekt) { try { laufzeit = await laufzeitStatus(projekt); } catch (e) { console.warn('[jobs] laufzeit:', e.message); } }
    // Garantie-Fortschritt: Bewerbungen dieser Stelle seit Vertragsstart vs. Ziel.
    // Garantie-Fortschritt je Typ. Effektive Art inkl. Legacy-Fallback (garantie=true ohne Typ
    // → einstellung, Prüf-Marker). Erreicht = eindeutige PERSONEN seit Vertragsstart.
    const gArt = projekt?.garantie_art || (projekt?.garantie ? 'einstellung' : null);
    if (gArt) {
      try {
        const ziel = projekt.garantie_ziel ?? (gArt === 'einstellung' ? 1 : null);
        const pruefen = !!projekt.garantie_pruefen || (!!projekt.garantie && !projekt.garantie_art);
        const { data: brows = [] } = await supabase.from('talentone_bewerbungen')
          .select('id, job_id, email, telefon, created_at').eq('job_id', data.id);
        const seitStart = (projekt.start_datum)
          ? brows.filter(b => b.created_at >= projekt.start_datum) : brows;
        let rows = seitStart;
        if (gArt === 'einstellung') {
          // Eingestellt = intern eingestellt='ja' ODER Kundenfeedback-Status 'eingestellt' (je Person einmal).
          const ids = seitStart.map(b => b.id);
          const eingestellt = new Set();
          if (ids.length) {
            const [{ data: nz = [] }, { data: fb = [] }] = await Promise.all([
              supabase.from('talentone_bewerber_notizen')
                .select('bewerbung_id').in('bewerbung_id', ids).eq('eingestellt', 'ja'),
              supabase.from('talentone_bewerber_kundenfeedback')
                .select('bewerbung_id').in('bewerbung_id', ids).eq('status', 'eingestellt'),
            ]);
            for (const n of (nz || [])) eingestellt.add(n.bewerbung_id);
            for (const f of (fb || [])) eingestellt.add(f.bewerbung_id);
          }
          rows = seitStart.filter(b => eingestellt.has(b.id));
        }
        data.garantie_fortschritt = { art: gArt, erreicht: anzahlPersonen(rows), eingaenge: rows.length, ziel, pruefen };
      } catch (e) { console.warn('[jobs] garantie-fortschritt:', e.message); }
    }
    // „Vertrag gilt auch für": andere Stellen, die sich dasselbe Projekt teilen.
    const { data: andere = [] } = await supabase.from('talentone_jobs')
      .select('id, stelle').eq('projekt_id', data.projekt_id).neq('id', data.id);
    geteilt_mit = (andere || []).map(j => ({ id: j.id, stelle: j.stelle || 'Unbenannte Stelle' }));
  }
  res.json({ job: data, projekt, meta, laufzeit, geteilt_mit });
});

/* Projektangaben aus dem „Neue Stelle"-Dialog für ein ÜBERNOMMENES Projekt: nur was
   ausdrücklich gesetzt ist, damit Garantie/Status aus dem Angebot erhalten bleiben. */
function projektVorgaben(b, kunde) {
  const patch = {};
  if (b.projekt_status && b.projekt_status !== 'vorbereitung') patch.status = b.projekt_status;
  if (b.projektdauer) patch.projektdauer = b.projektdauer;
  if (b.fotograf_noetig && kunde.agentur === 'nowagwirth') patch.fotograf_noetig = true;
  if (b.zahlung_aufgeteilt) patch.zahlung_aufgeteilt = true;
  if (b.kickoff_termin) patch.kickoff_termin = b.kickoff_termin;
  if (b.garantie) {
    patch.garantie = true;
    if (b.garantie_details) patch.garantie_details = String(b.garantie_details).trim();
  }
  return patch;
}

/* POST /api/jobs/quick-create
   Erstellt einen Job für einen BESTEHENDEN Kunden via URL/PDF/Manual/Formular.
   body: { kunde_id, mode: 'url'|'file'|'manual'|'formular', url?|fileData+fileType?|job?, customText? } */
router.post('/quick-create', async (req, res) => {
  const {
    kunde_id, mode, customText, projekttyp,
    projektdauer, fotograf_noetig, zahlung_aufgeteilt, garantie, garantie_details,
    // Neu: Start-Status + Kick-Off-Termin
    projekt_status, kickoff_termin,
  } = req.body || {};
  if (!kunde_id) return res.status(400).json({ error: 'kunde_id ist Pflicht.' });
  // 'sonstiges' = Nicht-Recruiting-Projekt (z. B. Video) — zählt NICHT als Bewerbungs-Ziel.
  const pt = ['neukundengewinnung', 'sonstiges'].includes(projekttyp) ? projekttyp : 'mitarbeitergewinnung';

  const { data: kunde, error: kErr } = await supabase
    .from('talentone_kunden').select('*').eq('id', kunde_id).maybeSingle();
  if (kErr || !kunde) return res.status(404).json({ error: 'Kunde nicht gefunden.' });

  // Modus „formular" — Wartendes Projekt + Briefing-Anfrage-Mail
  if (mode === 'formular') {
    if (!kunde.email) return res.status(400).json({ error: 'Kunde hat keine E-Mail-Adresse.' });
    const { data: job, error: jErr } = await supabase
      .from('talentone_jobs')
      .insert({
        kunde_id,
        projekttyp: pt,
        stelle: pt === 'neukundengewinnung' ? '[Produkt-Briefing ausstehend]' : '[Briefing ausstehend]',
        eingabe_methode: 'neu',
        vorqualifizierung: pt === 'mitarbeitergewinnung' && kunde.agentur === 'nowagwirth',
        formdata_komplett: { _wartet_auf_briefing: true },
      })
      .select().single();
    if (jErr) return res.status(500).json({ error: `Job anlegen: ${jErr.message}` });

    // Mail mit Briefing-Formular-Link versenden — Formular unter /formular/:token
    // (nicht /upload/:token — das ist nur der Datei-Upload). Braucht formular_token.
    let token = kunde.formular_token;
    if (!token) {
      token = randomUUID();
      await supabase.from('talentone_kunden').update({ formular_token: token }).eq('id', kunde_id);
    }
    const formularUrl = `${getPublicBaseUrl(kunde.agentur)}/formular/${token}`;

    try {
      await sendFormularEinladung({
        to: kunde.email,
        kunde,
        ansprechpartner: kunde.ansprechpartner,
        formularUrl,
        customText,
        agentur: kunde.agentur,
        projekttyp: pt,
      });
    } catch (err) {
      console.error('[jobs/quick-create/formular] Mail:', err.message);
      // Job bleibt — Team kann manuell nachfassen
    }
    notifyKunde(kunde, `📋 Onboarding-Formular an Kunden gesendet am ${new Date().toLocaleDateString('de-DE')}`)
      .catch(err => console.warn('[jobs/quick-create/formular close-note]', err.message));

    // Projekt: freies Angebots-/Platzhalter-Projekt nehmen. Einen neuen Platzhalter nur,
    // wenn der Kunde kein offenes Projekt hat, und dann mit der Stelle verknüpft.
    let projekte = [];
    try { projekte = await offeneProjekte(kunde_id); } catch (e) { console.error('[quick-create projekte]', e.message); }
    let projektHinweis = null;
    try {
      const frei = await uebernimmFreiesProjekt(job, { projekte, patch: projektVorgaben(req.body, kunde) });
      if (frei) job.projekt_id = frei.id;
    } catch (e) { console.error('[quick-create projekt-übernahme]', e.message); }
    if (!job.projekt_id && projekte.length) {
      projektHinweis = 'Kein Platzhalter-Projekt angelegt: Der Kunde hat bereits ein offenes Projekt. Projektangaben bitte an der Stelle unter „Vertrag & Status“ eintragen.';
    } else if (!job.projekt_id) await supabase.from('talentone_projekte').insert({
      projekt: PLATZHALTER_PROJEKT,
      kunde: kunde.firmenname,
      kunde_id,
      agentur: kunde.agentur,
      status: projekt_status || 'vorbereitung',
      projektdauer: projektdauer || null,
      fotograf_noetig: kunde.agentur === 'nowagwirth' ? !!fotograf_noetig : false,
      zahlung_aufgeteilt: !!zahlung_aufgeteilt,
      garantie: !!garantie,
      garantie_details: garantie && garantie_details ? String(garantie_details).trim() : null,
      kickoff_termin: kickoff_termin || null,
    }).select('id').single().then(async ({ data: p, error }) => {
      if (error) return console.error('[quick-create projekt-insert]', error.message);
      await supabase.from('talentone_jobs').update({ projekt_id: p.id }).eq('id', job.id);
      job.projekt_id = p.id;
    }).catch(err => console.error('[quick-create projekt-insert]', err.message));

    return res.status(201).json({ job, mode: 'formular', mailSent: true, projekt_hinweis: projektHinweis });
  }

  // URL / PDF / Manual — extrahiert oder direkt übernommene Job-Daten
  let jobData = {};
  try {
    if (mode === 'manual') {
      const { job = {} } = req.body;
      if (!job.stelle?.trim()) return res.status(400).json({ error: 'Stelle ist Pflicht.' });
      jobData = {
        stelle: job.stelle.trim(),
        region: job.region || null,
        gehalt: job.gehalt || null,
        eingabe_methode: 'neu',
      };
    } else if (mode === 'url') {
      const { url } = req.body;
      if (!url?.trim()) return res.status(400).json({ error: 'URL fehlt.' });
      const extracted = await extractFromUrl(url);
      jobData = toJob(extracted, 'url', url);
      if (!jobData.stelle) jobData.stelle = 'Unbenannte Stelle';
    } else if (mode === 'file') {
      const { fileData, fileType } = req.body;
      if (!fileData) return res.status(400).json({ error: 'Datei fehlt.' });
      const extracted = await extractFromFile(fileData, fileType);
      jobData = toJob(extracted, 'pdf');
      if (!jobData.stelle) jobData.stelle = 'Unbenannte Stelle';
    } else {
      return res.status(400).json({ error: 'Unbekannter Modus.' });
    }

    const { data: job, error: jErr } = await supabase
      .from('talentone_jobs')
      .insert({
        ...jobData,
        kunde_id,
        projekttyp: pt,
        vorqualifizierung: pt === 'mitarbeitergewinnung' && kunde.agentur === 'nowagwirth',
      })
      .select().single();
    if (jErr) return res.status(500).json({ error: `Job anlegen: ${jErr.message}` });

    // Freies Angebots-/Platzhalter-Projekt des Kunden nehmen, sonst Projekt in Kanban
    // anlegen + den frischen Job direkt damit verknüpfen (projekt_id).
    let frei = null;
    try { frei = await uebernimmFreiesProjekt(job, { patch: projektVorgaben(req.body, kunde) }); }
    catch (e) { console.error('[quick-create projekt-übernahme]', e.message); }
    if (frei) { job.projekt_id = frei.id; invalidateKanban(); }
    const { data: projektRow, error: pErr } = frei ? {} : await supabase.from('talentone_projekte').insert({
      projekt: job.stelle || 'Neues Projekt',
      kunde: kunde.firmenname,
      kunde_id,
      agentur: kunde.agentur,
      status: projekt_status || 'vorbereitung',
      projektart: pt === 'neukundengewinnung' ? 'Neukundengewinnung' :
                  (kunde.agentur === 'talentone' ? 'TalentOne - Mitarbeitergewinnung' : 'Mitarbeitergewinnung'),
      gesuchte_positionen: job.stelle || null,
      standorte: job.region || null,
      projektdauer: projektdauer || null,
      fotograf_noetig: kunde.agentur === 'nowagwirth' ? !!fotograf_noetig : false,
      zahlung_aufgeteilt: !!zahlung_aufgeteilt,
      garantie: !!garantie,
      garantie_details: garantie && garantie_details ? String(garantie_details).trim() : null,
      kickoff_termin: kickoff_termin || null,
    }).select('id').single();
    if (pErr) console.error('[quick-create projekt-insert]', pErr.message);
    if (projektRow?.id) {
      await supabase.from('talentone_jobs').update({ projekt_id: projektRow.id }).eq('id', job.id);
      job.projekt_id = projektRow.id;
    }

    // Neue Stelle mit passendem Meta-Pixel vorbelegen (Gewerk-Vorschlag/Fallback).
    await prefillPixelFuerJob(job, kunde);

    res.status(201).json({ job });
  } catch (err) {
    console.error('[jobs/quick-create]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  const { kunde_id } = req.body || {};
  if (!kunde_id) return res.status(400).json({ error: 'kunde_id ist Pflicht.' });

  // Default vorqualifizierung: true bei nowagwirth-Kunden, false bei talentone
  let defaultVorqual = false;
  if (req.body?.vorqualifizierung === undefined) {
    const { data: k } = await supabase
      .from('talentone_kunden').select('agentur').eq('id', kunde_id).maybeSingle();
    defaultVorqual = k?.agentur === 'nowagwirth';
  }

  const insertRow = {
    vorqualifizierung: defaultVorqual,
    ...req.body,
  };

  const { data, error } = await supabase
    .from('talentone_jobs')
    .insert(insertRow)
    .select()
    .single();
  if (error) return res.status(500).json({ error: error.message });
  // Umbau: jede neue Stelle bekommt automatisch ihr Projekt.
  let projekt = null;
  try { projekt = await ensureProjektFuerJob(data); if (projekt) data.projekt_id = projekt.id; }
  catch (e) { console.warn('[jobs POST ensureProjekt]', e.message); }
  // Kunde für den Pixel-Vorschlag laden (Branche) und neue Stelle vorbelegen.
  const { data: kundeFuerPixel } = await supabase
    .from('talentone_kunden').select('branche').eq('id', data.kunde_id).maybeSingle();
  await prefillPixelFuerJob(data, kundeFuerPixel);
  res.status(201).json({ job: data, projekt });
});

const ALLOWED_JOB_FIELDS = [
  'stelle', 'region', 'gehalt', 'benefits', 'besonderheiten',
  'reisebereitschaft', 'quereinsteiger', 'eingabe_methode', 'url',
  'formdata_komplett', 'analyse_ergebnis', 'bewerbung_email',
  'interne_spalten', 'vorqualifizierung', 'vorqualifizierung_felder', 'wichtige_kriterien',
  // Projekttyp „Neukundengewinnung" (Migration 021):
  'projekttyp', 'neukunden_daten', 'neukunden_vorschlag',
  // Arbeitshinweise-Banner (Migration 023)
  'arbeitshinweise',
  // Tab-Häkchen (manuelle Erledigt-Overrides pro Tab)
  'tab_status',
  // Verknüpfung zur Projektübersicht (Migration 066)
  'projekt_id',
  // Daten-nach-Creatives-geändert-Warnung (Migration 051) — zum Ausblenden per PATCH
  'daten_geaendert_nach_creatives_at',
  // Anonyme Stelle: neutrale Identität (Migration 118)
  'anonym',
  // Meta-Pixel-Zuordnung je Stelle (Migration 120)
  'pixel_id',
  // Go-Live-Checkliste (Migration 122) — i. d. R. via PATCH /:id/golive gepflegt,
  // aber im Allowlist, damit ein direktes Setzen (z. B. Reset) möglich bleibt.
  'golive_checkliste',
];

router.patch('/:id', async (req, res) => {
  const patch = Object.fromEntries(
    Object.entries(req.body || {}).filter(([k]) => ALLOWED_JOB_FIELDS.includes(k))
  );

  // Vorqualifizierung aktiviert, aber keine Felder mitgegeben → Standard-Set direkt
  // schreiben, damit nie ein leeres/ausgegrautes Vorqual-Grid entsteht. KI-Vorschläge
  // (vorqualifizierung-vorschlaege) können es später ergänzen/ersetzen.
  if (patch.vorqualifizierung === true && patch.vorqualifizierung_felder === undefined) {
    const { data: cur } = await supabase
      .from('talentone_jobs')
      .select('vorqualifizierung_felder')
      .eq('id', req.params.id)
      .maybeSingle();
    const curFelder = Array.isArray(cur?.vorqualifizierung_felder)
      ? cur.vorqualifizierung_felder.filter(f => f && f.name)
      : [];
    if (curFelder.length === 0) patch.vorqualifizierung_felder = VORQUAL_STANDARD;
  }

  // Invariante: jedes Kriterium referenziert genau EIN Vorqual-Feld.
  // "Führerschein B" wird auf das bestehende Feld "Führerschein" gezogen (keine
  // Doppel-Spalte); echtes Neuland ("Schwindelfreiheit") legt ein Feld an.
  if (patch.wichtige_kriterien !== undefined) {
    const { data: cur } = await supabase.from('talentone_jobs')
      .select('vorqualifizierung, vorqualifizierung_felder').eq('id', req.params.id).maybeSingle();
    const basisFelder = patch.vorqualifizierung_felder !== undefined
      ? patch.vorqualifizierung_felder
      : effektiveVorqualFelder({ ...cur, vorqualifizierung: patch.vorqualifizierung ?? cur?.vorqualifizierung });
    const sync = syncKriterienMitFeldern({ kriterien: patch.wichtige_kriterien, felder: basisFelder });
    patch.wichtige_kriterien = sync.kriterien;
    patch.vorqualifizierung_felder = sync.felder;
  }

  const { data, error } = await supabase
    .from('talentone_jobs')
    .update(patch)
    .eq('id', req.params.id)
    .select()
    .single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ job: data });
});

// GET /api/jobs/:id/tab-status → { auto, manual, effective }
// Auto-Erkennung pro Tab + manuelle Overrides (talentone_jobs.tab_status).
router.get('/:id/tab-status', async (req, res) => {
  const jobId = req.params.id;
  const { data: job } = await supabase.from('talentone_jobs')
    .select('id, stelle, region, benefits, gehalt, besonderheiten, tab_status')
    .eq('id', jobId).maybeSingle();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });

  const [creativesRes, adcopiesRes, funnelsRes, versandRes] = await Promise.all([
    supabase.from('talentone_creatives').select('id', { count: 'exact', head: true })
      .eq('job_id', jobId).eq('archiviert', false),
    supabase.from('talentone_adcopies').select('id', { count: 'exact', head: true }).eq('job_id', jobId),
    supabase.from('talentone_funnels').select('veroeffentlicht, extern, extern_url').eq('job_id', jobId),
    supabase.from('talentone_versand').select('typ').eq('job_id', jobId),
  ]);

  const hatEntwurfsversand = (versandRes.data || []).some(v => (v.typ || '').startsWith('entwurf_runde_'));
  const auto = computeAutoTabStatus({
    job,
    creativesActiveCount: creativesRes.count || 0,
    adcopiesCount: adcopiesRes.count || 0,
    funnels: funnelsRes.data || [],
    hatEntwurfsversand,
  });
  const manual = job.tab_status && typeof job.tab_status === 'object' ? job.tab_status : {};

  // „Neu"-Zähler für den Bewerber-Bereich: eindeutige Personen, deren weiteste
  // Bearbeitungsstufe noch 'neu' ist (gleiche Ableitung wie die Bewerberliste).
  let bewerberNeu = 0;
  try {
    const { data: bew = [] } = await supabase.from('talentone_bewerbungen')
      .select('id, job_id, email, telefon').eq('job_id', jobId);
    const bewIds = bew.map(b => b.id);
    if (bewIds.length) {
      const [{ data: notizen = [] }, { data: fbs = [] }, { data: komm = [] }] = await Promise.all([
        supabase.from('talentone_bewerber_notizen').select('bewerbung_id, ampel, notizen, anrufversuche, vg_vereinbart_am, eingestellt, kunde_kontaktiert, nw_kontaktiert, kriterien_check').in('bewerbung_id', bewIds),
        supabase.from('talentone_bewerber_kundenfeedback').select('bewerbung_id, status, vorstellungsgespraech_am').in('bewerbung_id', bewIds),
        supabase.from('talentone_bewerber_kommentare').select('bewerbung_id').in('bewerbung_id', bewIds),
      ]);
      const notizByBew = Object.fromEntries((notizen || []).map(n => [n.bewerbung_id, n]));
      const fbByBew = Object.fromEntries((fbs || []).map(f => [f.bewerbung_id, f]));
      const hatKomm = new Set((komm || []).map(k => k.bewerbung_id));
      const keyVon = b => deriveBearbeitung(notizByBew[b.id] || {}, fbByBew[b.id] || null, hatKomm.has(b.id));
      for (const gruppe of personenGruppen(bew)) {
        const rang = Math.max(...gruppe.map(b => BEARB_RANK[keyVon(b)] ?? 0));
        if (rang === BEARB_RANK.neu) bewerberNeu += 1;
      }
    }
  } catch (e) { console.warn('[jobs] bewerber-neu:', e.message); }

  res.json({ auto, manual, effective: effectiveTabStatus(auto, manual), bewerber_neu: bewerberNeu });
});

router.delete('/:id', async (req, res) => {
  const jobId = req.params.id;
  const { data: job } = await supabase.from('talentone_jobs')
    .select('id, kunde_id, stelle').eq('id', jobId).maybeSingle();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });

  // Storage-Dateien der Creatives einsammeln (best-effort — Löschen darf schiefgehen).
  try {
    const { deleteFromBucket } = await import('../storage.js');
    const { data: creatives } = await supabase.from('talentone_creatives')
      .select('image_url, video_url').eq('job_id', jobId);
    for (const c of creatives || []) {
      if (c.image_url) await deleteFromBucket('creatives', c.image_url).catch(() => {});
      if (c.video_url) await deleteFromBucket('creatives', c.video_url).catch(() => {});
    }
  } catch (e) { console.warn('[jobs/delete] storage cleanup failed:', e.message); }

  // Bewerbungen haben FK ON DELETE SET NULL — Kundenwunsch: mitlöschen.
  await supabase.from('talentone_bewerbungen').delete().eq('job_id', jobId);

  // Zugehöriges Projekt in talentone_projekte finden (Match kunde_id + Stelle) + löschen.
  if (job.kunde_id && job.stelle) {
    await supabase.from('talentone_projekte').delete()
      .eq('kunde_id', job.kunde_id).eq('projekt', job.stelle);
  }

  const { error } = await supabase.from('talentone_jobs').delete().eq('id', jobId);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

// Felder, die per KI vorgeschlagen werden können — Schlüssel im formdata_komplett.
const SUGGESTIBLE_FIELDS = {
  unterschied:               'Was unterscheidet das Unternehmen von anderen Arbeitgebern? (2-3 Sätze, konkret, kein Marketing-Sprech)',
  mitarbeiter_gerne:         'Warum arbeiten Mitarbeiter gerne hier? (2-3 Sätze, was Mitarbeiter selbst sagen würden)',
  unternehmenskultur:        'Wie ist die Unternehmenskultur? (1-2 Sätze)',
  ausbildung:                'Welche Ausbildung / Qualifikation passt zur Stelle? (1 Satz, konkret)',
  kandidat_eigenschaften:    'Welche Eigenschaften sollte der ideale Kandidat mitbringen? (2-3 Stichpunkte als Fließtext)',
};

/* GET /api/jobs/:id/pixel-context
   Interner Kontext für die Meta-Pixel-Zuordnung (Stelle-Dropdown + Kacheln in
   Funnel/Meta). NUR intern (requireAuth). Liefert aktive Pixel, aktuellen,
   Gewerk-Vorschlag, den projekte.pixel-Freitext und den CAPI-Token.
   WICHTIG: Dieser Endpoint ist intern. Der Token taucht NIE in Portal-/Public-/
   Review-/Mail-Antworten auf. */
function maskToken(tok) {
  if (!tok) return null;
  const s = String(tok);
  if (s.length <= 4) return '••••';
  return '••••••••' + s.slice(-4);
}
router.get('/:id/pixel-context', async (req, res) => {
  try {
    const { data: job } = await supabase
      .from('talentone_jobs').select('id, stelle, kunde_id, projekt_id, pixel_id').eq('id', req.params.id).maybeSingle();
    if (!job) return res.status(404).json({ error: 'Stelle nicht gefunden.' });

    const [{ data: pixel = [] }, { data: kunde }, projektRes, funnelRes] = await Promise.all([
      supabase.from('talentone_pixel').select('*').order('fallback', { ascending: false }).order('name'),
      supabase.from('talentone_kunden').select('branche').eq('id', job.kunde_id).maybeSingle(),
      job.projekt_id
        ? supabase.from('talentone_projekte').select('pixel').eq('id', job.projekt_id).maybeSingle()
        : Promise.resolve({ data: null }),
      // Neuester Funnel der Stelle: dessen hinterlegte Pixel-ID + Herkunft (gelesen/angenommen),
      // bzw. für Onepage-Funnels der Hinweis „im Builder prüfen".
      supabase.from('talentone_funnels')
        .select('funnel_typ, pixel_id, pixel_id_quelle')
        .eq('job_id', job.id).eq('sprache', 'de').order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ]);

    const aktive = pixel.filter(p => p.aktiv);
    const byId = Object.fromEntries(pixel.map(p => [p.id, p]));
    const { vorschlag, gewerk, viaFallback } = suggestPixel({ stelle: job.stelle, branche: kunde?.branche }, pixel);
    const aktuell = job.pixel_id ? byId[job.pixel_id] : null;
    const token = process.env.META_CAPI_TOKEN || null;
    let tracking = null;
    try { tracking = await trackingFuerJob(job.id, 7); } catch (e) { console.warn('[pixel-context tracking]', e.message); }

    const funnel = funnelRes?.data || null;
    const funnelPixel = funnel ? {
      typ: funnel.funnel_typ || null,
      pixel_id: funnel.pixel_id || null,
      quelle: funnel.pixel_id_quelle || null,            // 'gelesen' | 'angenommen' | null
      // Onepage ohne hinterlegte Pixel-Info → im Onepage-Builder prüfen (nicht auslesbar).
      onepage_pruefen: funnel.funnel_typ === 'onepage' && !funnel.pixel_id,
    } : null;

    res.json({
      aktiv_liste: aktive.map(p => ({ id: p.id, name: p.name, gewerk: p.gewerk, meta_pixel_id: p.meta_pixel_id, fallback: p.fallback })),
      aktueller: job.pixel_id || null,
      aktueller_pixel: aktuell ? { id: aktuell.id, name: aktuell.name, gewerk: aktuell.gewerk, meta_pixel_id: aktuell.meta_pixel_id, aktiv: aktuell.aktiv, fallback: aktuell.fallback } : null,
      vorschlag: vorschlag ? { id: vorschlag.id, name: vorschlag.name, gewerk: vorschlag.gewerk, meta_pixel_id: vorschlag.meta_pixel_id, via_fallback: viaFallback } : null,
      vorschlag_gewerk: gewerk,
      projekt_pixel_freitext: projektRes?.data?.pixel || null,
      funnel_pixel: funnelPixel,         // Funnel-hinterlegter Pixel (gelesen/angenommen) + Onepage-Hinweis
      capi_token: token,                 // intern: Kopier-Button
      capi_token_masked: maskToken(token),
      tracking,                          // { bewerbungen, events, quote, pixel_feuert_nicht, pixel_ohne_bewerbung, … } letzte 7 T
    });
  } catch (e) {
    console.error('[jobs/pixel-context]', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* ═════════════════════ Go-Live-Checkliste (Migration 122) ═════════════════════
   GET  /api/jobs/:id/golive  → funnel_typ + auto-Signale + gespeicherte Haken.
   PATCH/api/jobs/:id/golive  body { key, done } → ein manueller Haken (Datum+Nutzer).
   Auto-Signale werden live berechnet (nie gespeichert):
     funnel_live        = Funnel veröffentlicht ODER Live-URL gesetzt
     test_bewerbung     = eine Bewerbung mit raw.test=true ist eingegangen
     pixel_event        = Tracking-Report zeigt Events > 0 (letzte 90 T)
     kampagne_zugeordnet= dem Job ist eine Meta-Kampagne/Ad-Set zugeordnet */
async function goliveAutoSignale(jobId, funnel) {
  const [tracking, testRes] = await Promise.all([
    trackingFuerJob(jobId, 90).catch(() => ({ events: 0, hat_kampagne: false })),
    supabase.from('talentone_bewerbungen')
      .select('id', { count: 'exact', head: true })
      .eq('job_id', jobId).filter('raw->>test', 'eq', 'true'),
  ]);
  return {
    funnel_live: !!(funnel?.veroeffentlicht || (funnel?.extern_url || '').trim()),
    test_bewerbung: (testRes?.count || 0) > 0,
    pixel_event: (tracking?.events || 0) > 0,
    kampagne_zugeordnet: !!tracking?.hat_kampagne,
  };
}

router.get('/:id/golive', async (req, res) => {
  try {
    const { data: job } = await supabase
      .from('talentone_jobs').select('id, golive_checkliste').eq('id', req.params.id).maybeSingle();
    if (!job) return res.status(404).json({ error: 'Stelle nicht gefunden.' });
    const { data: funnel } = await supabase
      .from('talentone_funnels')
      .select('funnel_typ, veroeffentlicht, extern, extern_url, manual_webhook_done, manual_pixel_done')
      .eq('job_id', req.params.id).eq('sprache', 'de').order('created_at', { ascending: false }).limit(1).maybeSingle();

    const auto = await goliveAutoSignale(req.params.id, funnel);
    res.json({
      funnel_typ: funnel?.funnel_typ || null,
      checkliste: (job.golive_checkliste && typeof job.golive_checkliste === 'object') ? job.golive_checkliste : {},
      auto,
      // Alt-Haken aus der Funnel-Zeile — zum Vorbelegen, falls die Checkliste noch leer ist.
      legacy: { webhook_eingetragen: !!funnel?.manual_webhook_done, pixel_hinterlegt: !!funnel?.manual_pixel_done },
    });
  } catch (e) {
    console.error('[jobs/golive GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* Liegenbleiber-Pause: „Warten auf Kunde bis <Datum>" mit Pflichtgrund.
   PUT { bis: 'YYYY-MM-DD', grund } · DELETE hebt die Pause auf. */
router.put('/:id/liegen-pause', async (req, res) => {
  const { bis, grund } = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(bis || ''))) return res.status(400).json({ error: 'Datum (bis) fehlt.' });
  if (!String(grund || '').trim()) return res.status(400).json({ error: 'Grund ist Pflicht.' });
  const heute = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  if (bis < heute) return res.status(400).json({ error: 'Datum liegt in der Vergangenheit.' });
  const patch = { liegen_pause_bis: bis, liegen_pause_grund: String(grund).trim().slice(0, 500), liegen_pause_von: req.user?.email || null, liegen_pause_am: new Date().toISOString() };
  const { data, error } = await supabase.from('talentone_jobs').update(patch).eq('id', req.params.id)
    .select('id, liegen_pause_bis, liegen_pause_grund, liegen_pause_von, liegen_pause_am').maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Stelle nicht gefunden.' });
  invalidateKanban();
  res.json(data);
});
/* Stelle abbrechen: Projekt-Status 'abgebrochen' (Endstatus) mit Pflichtgrund.
   Verschwindet damit aus dem Liegenbleiber-Wächter und aus „Vorbereitung".
   Teilt die Stelle ihr Projekt mit anderen Stellen → 409 (erst Vertrag trennen). */
router.post('/:id/abbrechen', async (req, res) => {
  const grund = String(req.body?.grund || '').trim();
  if (!grund) return res.status(400).json({ error: 'Grund ist Pflicht.' });
  try {
    const { data: job } = await supabase.from('talentone_jobs').select('id, projekt_id, stelle').eq('id', req.params.id).maybeSingle();
    if (!job) return res.status(404).json({ error: 'Stelle nicht gefunden.' });
    if (!job.projekt_id) return res.status(409).json({ error: 'Stelle hat kein Projekt.' });
    const { data: andere = [] } = await supabase.from('talentone_jobs').select('id, stelle').eq('projekt_id', job.projekt_id).neq('id', job.id);
    if (andere.length) return res.status(409).json({ error: `Vertrag ist mit ${andere.map(a => a.stelle).join(', ')} geteilt — erst unter „Vertrag & Status" trennen.` });
    const { data, error } = await supabase.from('talentone_projekte')
      .update({ status: 'abgebrochen', abbruch_grund: grund.slice(0, 1000), abgebrochen_am: new Date().toISOString(), abgebrochen_von: req.user?.email || null })
      .eq('id', job.projekt_id).select('id, status, abbruch_grund, abgebrochen_am, abgebrochen_von').maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    invalidateKanban();
    res.json(data);
  } catch (e) {
    console.error('[jobs/abbrechen]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.delete('/:id/liegen-pause', async (req, res) => {
  const { error } = await supabase.from('talentone_jobs')
    .update({ liegen_pause_bis: null, liegen_pause_grund: null, liegen_pause_von: null, liegen_pause_am: null }).eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  invalidateKanban();
  res.json({ ok: true });
});

router.patch('/:id/golive', async (req, res) => {
  const { key, done } = req.body || {};
  if (!key || typeof key !== 'string') return res.status(400).json({ error: 'key ist Pflicht.' });
  try {
    const { data: job } = await supabase
      .from('talentone_jobs').select('golive_checkliste').eq('id', req.params.id).maybeSingle();
    if (!job) return res.status(404).json({ error: 'Stelle nicht gefunden.' });
    const cl = (job.golive_checkliste && typeof job.golive_checkliste === 'object') ? { ...job.golive_checkliste } : {};
    if (done) {
      cl[key] = { done: true, at: new Date().toISOString(), by: req.user?.email || null };
    } else {
      delete cl[key];
    }
    const { error: uErr } = await supabase
      .from('talentone_jobs').update({ golive_checkliste: cl }).eq('id', req.params.id);
    if (uErr) return res.status(500).json({ error: uErr.message });
    res.json({ checkliste: cl });
  } catch (e) {
    console.error('[jobs/golive PATCH]', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* POST /api/jobs/:id/felder-vorschlaege  body: { felder?: string[] }
   Generiert plausible Texte für leere Felder basierend auf allen vorhandenen Job- und Kundeninfos. */
router.post('/:id/felder-vorschlaege', async (req, res) => {
  const requested = Array.isArray(req.body?.felder) ? req.body.felder.filter(k => SUGGESTIBLE_FIELDS[k]) : null;
  const targetKeys = requested?.length ? requested : Object.keys(SUGGESTIBLE_FIELDS);

  try {
    const { data: job, error: jE } = await supabase
      .from('talentone_jobs').select('*').eq('id', req.params.id).single();
    if (jE || !job) return res.status(404).json({ error: 'Job nicht gefunden.' });
    const { data: kunde } = await supabase
      .from('talentone_kunden').select('*').eq('id', job.kunde_id).single();

    const fd = job.formdata_komplett || {};
    const benefits = Array.isArray(job.benefits) ? job.benefits : [];

    const briefing = `BRIEFING:

★ WICHTIGSTE QUELLE — Besonderheiten der Stelle (aus dem Import/Briefing; hier stecken die echten Infos zu Unterschied, Kultur, Aufgaben, Anforderungen):
${job.besonderheiten || '(leer)'}
Benefits: ${benefits.join(', ') || '-'}

Ergänzender Kontext:
Firma: ${kunde?.firmenname || '-'}
Branche: ${kunde?.branche || '-'}
Mitarbeiterzahl: ${fd.mitarbeiter_anzahl || '-'}
Website: ${kunde?.website_url || '-'}
Stelle: ${job.stelle || '-'}
Region: ${job.region || '-'}
Gehalt: ${job.gehalt || '-'}

Bisherige Antworten:
- Unterschied: ${fd.unterschied || '(leer)'}
- Mitarbeiter-gerne-hier: ${fd.mitarbeiter_gerne || '(leer)'}
- Kultur: ${fd.unternehmenskultur || '(leer)'}
- Ausbildung: ${fd.ausbildung || '(leer)'}
- Kandidat-Eigenschaften: ${fd.kandidat_eigenschaften || '(leer)'}
- Soft Skills: ${(Array.isArray(fd.soft_skills) ? fd.soft_skills.join(', ') : '') || '-'}`;

    const feldBeschreibung = targetKeys
      .map(k => `- "${k}": ${SUGGESTIBLE_FIELDS[k]}`)
      .join('\n');

    const prompt = `Du füllst leere Briefing-Felder für eine Recruiting-Kampagne plausibel vor. Sprache: Deutsch, Du-Ansprache wo passend, locker, KEIN HR-Sprech.

${briefing}

Generiere konkrete Vorschläge für folgende Felder (nur die, die hier gelistet sind):
${feldBeschreibung}

Wichtig:
- Nutze VORRANGIG die "Besonderheiten der Stelle" als Quelle — dort stehen die konkreten, echten Angaben dieses Betriebs. Greife Formulierungen und Fakten daraus auf, statt Allgemeinplätze aus der Branche zu erfinden.
- Branche/Website/Stelle sind nur ergänzender Kontext, wenn die Besonderheiten zu einem Feld nichts hergeben.
- Plausibel und konkret, kein Stock-Sprech
- Wenn bestehende "bisherige Antworten" hilfreich sind, baue darauf auf, statt zu widersprechen

Antworte NUR mit JSON, keine Markdown-Backticks:
{ ${targetKeys.map(k => `"${k}": "<Vorschlag>"`).join(', ')} }`;

    const data = await callClaudeWithRetry({
      model: 'claude-sonnet-4-6',
      max_tokens: 1500,
      messages: [{ role: 'user', content: prompt }],
    });
    const parsed = parseJsonContent(data);
    const vorschlaege = {};
    for (const k of targetKeys) {
      if (typeof parsed[k] === 'string' && parsed[k].trim()) {
        vorschlaege[k] = parsed[k].trim();
      }
    }
    res.json({ vorschlaege });
  } catch (err) {
    console.error('[felder-vorschlaege]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/create-projekt
   Idempotent: legt ein Projekt in talentone_projekte fuer den Job an,
   falls fuer den Kunden noch keins existiert. Uebertraegt vorhandene
   Job-Infos (Stelle, Region, Projekttyp) als Startwerte. */
router.post('/:id/create-projekt', async (req, res) => {
  const { data: job, error: jE } = await supabase.from('talentone_jobs')
    .select('id, kunde_id, stelle, region, projekttyp, formdata_komplett').eq('id', req.params.id).maybeSingle();
  if (jE) return res.status(500).json({ error: jE.message });
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });

  // Existiert schon eins fuer diesen Kunden? Dann bestehendes zurueckgeben + Job verknüpfen.
  const { data: existing } = await supabase.from('talentone_projekte')
    .select('*').eq('kunde_id', job.kunde_id)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (existing) {
    await supabase.from('talentone_jobs').update({ projekt_id: existing.id }).eq('id', job.id);
    return res.status(200).json({ projekt: existing, already_existed: true });
  }

  const { data: kunde } = await supabase.from('talentone_kunden')
    .select('id, firmenname, email, agentur, close_lead_id').eq('id', job.kunde_id).maybeSingle();
  if (!kunde) return res.status(404).json({ error: 'Kunde nicht gefunden.' });

  const istNeu = job.projekttyp === 'neukundengewinnung';
  const istPlatzhalter = !!(job.formdata_komplett?._wartet_auf_briefing);
  const finalAgentur = kunde.agentur === 'nowagwirth' ? 'nowagwirth' : 'talentone';

  const { data: created, error: iErr } = await supabase.from('talentone_projekte').insert({
    projekt: istPlatzhalter ? '[Wartet auf Briefing]' : (job.stelle || kunde.firmenname || 'Neues Projekt'),
    kunde: kunde.firmenname || kunde.email,
    kunde_id: kunde.id,
    status: 'vorbereitung',
    agentur: finalAgentur,
    projektart: istNeu ? 'Neukundengewinnung' :
                (finalAgentur === 'talentone' ? 'TalentOne - Mitarbeitergewinnung' : 'Mitarbeitergewinnung'),
    gesuchte_positionen: job.stelle || null,
    standorte: job.region || null,
    email: kunde.email || null,
    close_lead_id: kunde.close_lead_id || null,
    updated_at: new Date().toISOString(),
  }).select().single();
  if (iErr) return res.status(500).json({ error: iErr.message });

  await supabase.from('talentone_jobs').update({ projekt_id: created.id }).eq('id', job.id);
  res.status(201).json({ projekt: created, already_existed: false });
});

/* POST /api/jobs/:id/vertrag-trennen
   Löst eine Stelle aus einem geteilten Projekt heraus: legt ein EIGENES Projekt an
   (kopiert Vertrags-/Statusfelder als Startwert) und verknüpft nur diese Stelle damit. */
router.post('/:id/vertrag-trennen', async (req, res) => {
  const { data: job } = await supabase.from('talentone_jobs')
    .select('id, kunde_id, stelle, region, projekttyp, projekt_id').eq('id', req.params.id).maybeSingle();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
  if (!job.projekt_id) { const p = await ensureProjektFuerJob(job); return res.json({ projekt: p, getrennt: false }); }

  // Teilen überhaupt andere Stellen das Projekt? Sonst gibt es nichts zu trennen.
  const { count } = await supabase.from('talentone_jobs')
    .select('id', { count: 'exact', head: true }).eq('projekt_id', job.projekt_id).neq('id', job.id);
  const { data: alt } = await supabase.from('talentone_projekte').select('*').eq('id', job.projekt_id).maybeSingle();
  if (!count) return res.json({ projekt: alt, getrennt: false });   // schon exklusiv

  const copy = {};
  for (const f of ['status', 'vertragsmodell', 'laufzeit_wert', 'laufzeit_einheit', 'start_datum',
    'garantie', 'garantie_details', 'zahlung_aufgeteilt', 'werbebudget_modus', 'tagesbudget_empfehlung',
    'monatsbudget_euro', 'agentur', 'projektart', 'kunde', 'close_lead_id', 'email', 'kickoff_termin',
    'geplanter_livegang', 'live_termin', 'start_phase1', 'startdatum_abo']) {
    if (alt && alt[f] !== undefined) copy[f] = alt[f];
  }
  const { data: created, error } = await supabase.from('talentone_projekte').insert({
    ...copy,
    projekt: (job.stelle || '').trim() || alt?.projekt || 'Neue Stelle',
    kunde_id: job.kunde_id,
    gesuchte_positionen: job.stelle || null,
    standorte: job.region || null,
    updated_at: new Date().toISOString(),
  }).select().single();
  if (error) return res.status(500).json({ error: error.message });
  await supabase.from('talentone_jobs').update({ projekt_id: created.id }).eq('id', job.id);
  invalidateKanban();
  res.status(201).json({ projekt: created, getrennt: true });
});

/* POST /api/jobs/:id/send-creative-auftrag
   Manueller Auslöser aus dem Creatives-Tab. Ignoriert das Idempotenz-Flag
   (der Nutzer will explizit erneut senden), aktualisiert das Flag danach
   trotzdem als "zuletzt versendet" und schreibt einen Versand-Log-Eintrag. */
router.post('/:id/send-creative-auftrag', async (req, res) => {
  const { data: job } = await supabase.from('talentone_jobs')
    .select('*').eq('id', req.params.id).maybeSingle();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
  const { data: kunde } = await supabase.from('talentone_kunden')
    .select('*').eq('id', job.kunde_id).maybeSingle();
  if (!kunde) return res.status(404).json({ error: 'Kunde nicht gefunden.' });
  const { data: projekt } = await supabase.from('talentone_projekte')
    .select('id, live_termin, creative_auftrag_gesendet_at').eq('kunde_id', kunde.id)
    .order('created_at', { ascending: true }).limit(1).maybeSingle();
  const { count: fotoCount } = await supabase.from('talentone_referenzbilder')
    .select('id', { count: 'exact', head: true }).eq('kunde_id', kunde.id);

  const insideBase = process.env.INSIDE_BASE_URL || 'https://inside.talent-one.de';
  const creativesUrl = `${insideBase}/kunden/${kunde.id}/jobs/${job.id}/creatives`;

  try {
    const { sendCreativeAuftragMail } = await import('../mail.js');
    await sendCreativeAuftragMail({
      kunde, job, projekt: projekt || {},
      fotosVorhanden: (fotoCount || 0) > 0,
      creativesUrl,
      manuell: true,
    });
    if (projekt?.id) {
      await supabase.from('talentone_projekte')
        .update({ creative_auftrag_gesendet_at: new Date().toISOString() })
        .eq('id', projekt.id);
    }
    // Versand-Log
    await supabase.from('talentone_versand').insert({
      job_id: job.id, typ: 'creative_auftrag',
      empfaenger: 'info@nowagwirth.de',
    }).select().maybeSingle();
    res.json({ ok: true });
  } catch (err) {
    console.error('[send-creative-auftrag]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* GET /api/jobs/:id/foto-status — Warte-Zustand für Fotos/Logo (gemeinsame Quelle
   mit dem "Nächster Schritt"-Badge). null = nichts offen. */
router.get('/:id/foto-status', async (req, res) => {
  try {
    const { getFotoLogoWartenForJob } = await import('../foto-logo-warten.js');
    const warten = await getFotoLogoWartenForJob(req.params.id);
    res.json({ warten });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* POST /api/jobs/:id/send-pruefung  body: { to?, betreff?, customText? }
   Schickt dem Kunden den Prüf-Link zu den bereits erfassten Stellendaten.
   Legt bei Bedarf pruefung_token an, protokolliert typ='daten_pruefung'. */
router.post('/:id/send-pruefung', async (req, res) => {
  const { to, betreff, customText, mitUpload, umfang: umfangReq } = req.body || {};
  const { data: job } = await supabase.from('talentone_jobs')
    .select('*').eq('id', req.params.id).maybeSingle();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
  const { data: kunde } = await supabase.from('talentone_kunden')
    .select('*').eq('id', job.kunde_id).maybeSingle();
  if (!kunde) return res.status(404).json({ error: 'Kunde nicht gefunden.' });
  const empfaenger = (to || kunde.email || '').trim();
  if (!empfaenger) return res.status(400).json({ error: 'Empfänger-Mail fehlt.' });

  try {
    let token = job.pruefung_token;
    if (!token) {
      token = randomUUID();
      await supabase.from('talentone_jobs').update({ pruefung_token: token }).eq('id', job.id);
    }
    const pruefungUrl = `${getPublicBaseUrl(kunde.agentur)}/pruefung/${token}`;

    // Foto-Durchsicht: jede (Re-)Prüfung ist eine neue Durchsicht — bereits geprüfte
    // Freigaben zurücksetzen (auch früher bestätigte), damit der Kunde sie neu bewertet.
    const { data: resetRows } = await supabase.from('talentone_referenzbilder')
      .update({ kunde_freigabe: null, kunde_kommentar: null, kunde_geprueft_am: null })
      .eq('kunde_id', kunde.id).select('id');
    const fotosPruefen = (resetRows?.length || 0) > 0;

    // Kombinierter Versand: optional Logo/Foto-Upload-Link in DERSELBEN Mail mitschicken
    // (statt zwei getrennter Mails). Braucht den upload_token des Kunden.
    const umfang = ['beides', 'logo', 'fotos'].includes(umfangReq) ? umfangReq : 'beides';
    let uploadUrl = null;
    if (mitUpload) {
      let uToken = kunde.upload_token;
      if (!uToken) {
        uToken = randomUUID();
        await supabase.from('talentone_kunden').update({ upload_token: uToken }).eq('id', kunde.id);
      }
      uploadUrl = `${getPublicBaseUrl(kunde.agentur)}/upload/${uToken}`;
    }

    const { sendDatenPruefungMail } = await import('../mail.js');
    await sendDatenPruefungMail({ to: empfaenger, betreff, customText, kunde, job, pruefungUrl, uploadUrl, umfang, fotosPruefen });

    await supabase.from('talentone_versand').insert({
      job_id: job.id,
      empfaenger,
      betreff: (betreff || '').trim() || null,
      gesendet_von: req.user?.email || null,
      typ: 'daten_pruefung',
      inhalte: { pruefung_url: pruefungUrl, ...(uploadUrl ? { upload_url: uploadUrl, umfang } : {}) },
    });
    // Upload-Anfrage separat protokollieren, damit die „Fotos anfragen"-/Überfälligkeits-
    // Logik (typ='anfrage') auch bei der kombinierten Mail greift.
    if (uploadUrl) {
      await supabase.from('talentone_versand').insert({
        job_id: job.id, empfaenger, gesendet_von: req.user?.email || null,
        typ: 'anfrage', betreff: 'Foto- & Logo-Anfrage (kombiniert)',
        inhalte: { upload_url: uploadUrl, umfang, kombiniert: true },
      }).then(({ error }) => { if (error) console.warn('[send-pruefung anfrage-log]', error.message); });
    }
    notifyKunde(kunde, `📋 Daten-Prüfung${uploadUrl ? ' + Logo/Foto-Anfrage' : ''} an Kunden gesendet (${job.stelle || 'Stelle'}) — ${new Date().toLocaleDateString('de-DE')}`)
      .catch(err => console.warn('[send-pruefung close-note]', err.message));

    res.json({ ok: true, pruefung_url: pruefungUrl, upload_url: uploadUrl });
  } catch (err) {
    console.error('[send-pruefung]', err.message);
    res.status(500).json({ error: err.message });
  }
});


/* POST /api/jobs/:id/kriterien-vorschlag
   KI-Extraktion "Worauf achten wir?" aus vorhandenen Daten (Stelle, Briefing,
   Benefits, Besonderheiten, KO-Kriterien aus dem Funnel). Matcht die Vorschlaege
   fuzzy gegen die bestehenden Vorqual-Felder — nur echtes Neuland legt ein
   neues Feld an (Invariante: jedes Kriterium = genau ein Feld).
   Speichert NICHT — der Nutzer bestaetigt im Editor. */
router.post('/:id/kriterien-vorschlag', async (req, res) => {
  try {
    const { data: job } = await supabase.from('talentone_jobs')
      .select('*').eq('id', req.params.id).maybeSingle();
    if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
    const { data: kunde } = await supabase.from('talentone_kunden')
      .select('firmenname, branche').eq('id', job.kunde_id).maybeSingle();
    const { data: funnel } = await supabase.from('talentone_funnels')
      .select('screens').eq('job_id', job.id).eq('sprache', 'de')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();

    // KO-Kriterien aus dem Funnel einsammeln (Antwort-Optionen mit ko: true)
    const koAntworten = [];
    for (const s of (funnel?.screens || [])) {
      for (const o of (Array.isArray(s?.options) ? s.options : [])) {
        if (o?.ko && o?.text) koAntworten.push(`${s.text || s.headline || 'Frage'}: "${o.text}"`);
      }
    }

    const felder = effektiveVorqualFelder(job);
    const feldNamen = felder.map(f => f.name);
    const briefing = job.formdata_komplett && typeof job.formdata_komplett === 'object'
      ? JSON.stringify(job.formdata_komplett).slice(0, 2000) : '';

    const prompt = `Du hilfst einem Recruiting-Team bei der Telefon-Vorqualifizierung.
Leite aus den Daten ab, WORAUF bei Bewerbern fuer diese Stelle besonders zu achten ist.

Stelle: ${job.stelle || '-'}
Region: ${job.region || '-'}
Branche: ${kunde?.branche || '-'}
Gehalt: ${job.gehalt || '-'}
Benefits: ${Array.isArray(job.benefits) ? job.benefits.join(', ') : '-'}
Besonderheiten: ${job.besonderheiten || '-'}
${koAntworten.length ? `Bekannte KO-Kriterien aus dem Funnel:\n- ${koAntworten.join('\n- ')}` : ''}
${briefing ? `Briefing-Daten (Auszug): ${briefing}` : ''}

Es gibt bereits diese Pruef-Felder: ${feldNamen.join(', ') || '(keine)'}

Regeln:
- Ordne jedes Kriterium WENN MOEGLICH einem der vorhandenen Felder zu (Feldname exakt uebernehmen).
  Beispiel: "Fuehrerschein Klasse B" -> feld "Fuehrerschein", anforderung "Klasse B".
- Nur wenn wirklich kein Feld passt, gib einen neuen, kurzen Feldnamen an (z. B. "Schwindelfreiheit").
- anforderung = die konkrete Erwartung, kurz (z. B. "mind. 3 Jahre", "Klasse B", "gut").
- pflicht = true nur bei echten KO-Punkten (ohne das geht es nicht).
- Maximal 6 Kriterien, die wichtigsten zuerst.

NUR JSON, keine Backticks:
{ "kriterien": [ { "feld": "...", "anforderung": "...", "pflicht": true } ] }`;

    const data = await callClaudeWithRetry({
      model: 'claude-sonnet-4-6',
      max_tokens: 800,
      messages: [{ role: 'user', content: prompt }],
    });
    const parsed = parseJsonContent(data);
    const roh = Array.isArray(parsed?.kriterien) ? parsed.kriterien : [];

    // Fuzzy auf bestehende Felder ziehen + Invariante herstellen
    const sync = syncKriterienMitFeldern({
      kriterien: roh.map(k => ({
        kriterium: k?.feld ?? k?.kriterium ?? '',
        anforderung: k?.anforderung ?? null,
        pflicht: !!k?.pflicht,
      })),
      felder,
    });

    // Welche Felder waeren neu? (Transparenz im Editor)
    const neueFelder = sync.felder.filter(f => !feldNamen.includes(f.name)).map(f => f.name);
    res.json({ kriterien: sync.kriterien, felder: sync.felder, neue_felder: neueFelder });
  } catch (err) {
    console.error('[jobs/kriterien-vorschlag]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/kriterien-anfrage — "Kunden fragen: worauf sollen wir achten?"
   Kleine Mail an den Kunden mit Link ins Portal. */
router.post('/:id/kriterien-anfrage', async (req, res) => {
  try {
    const { data: job } = await supabase.from('talentone_jobs')
      .select('id, stelle, kunde_id').eq('id', req.params.id).maybeSingle();
    if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
    const { data: kunde } = await supabase.from('talentone_kunden')
      .select('*').eq('id', job.kunde_id).maybeSingle();
    if (!kunde?.email) return res.status(400).json({ error: 'Kunde hat keine E-Mail-Adresse.' });

    let token = kunde.portal_token;
    if (!token) {
      token = randomUUID();
      await supabase.from('talentone_kunden').update({ portal_token: token }).eq('id', kunde.id);
    }
    const portalUrl = `${getPublicBaseUrl(kunde.agentur)}/portal/${token}`;

    const { sendKriterienAnfrage } = await import('../mail.js');
    await sendKriterienAnfrage({
      to: kunde.email, kunde, job, portalUrl,
      customText: req.body?.customText || null,
    });

    await supabase.from('talentone_versand').insert({
      job_id: job.id,
      empfaenger: kunde.email,
      betreff: 'Worauf sollen wir achten? (Prüf-Kriterien)',
      gesendet_von: req.user?.email || null,
      typ: 'kriterien_anfrage',
      inhalte: { portal_url: portalUrl },
    });

    res.json({ ok: true, portalUrl });
  } catch (err) {
    console.error('[jobs/kriterien-anfrage]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* ═══════════ Neukunden: Formular-Auswertung → Daten-Vorschlag ═══════════
   Extrahiert ein hochgeladenes Formular (PDF/DOCX) und mappt per KI auf die
   neukunden_daten-Felder. Speichert NICHT direkt, sondern als Vorschlag
   (job.neukunden_vorschlag) — Übernahme erfolgt im Neukunden-Tab Feld für Feld.
   Quelle: dokument_id (Akte-Dokument) ODER datei_url ODER fileData (Direkt-Upload). */
router.post('/:id/neukunden/auswerten', async (req, res) => {
  const { fileData, fileType, dateiname, datei_url, dokument_id } = req.body || {};
  const { data: job } = await supabase.from('talentone_jobs').select('id, projekttyp').eq('id', req.params.id).maybeSingle();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
  if (job.projekttyp !== 'neukundengewinnung') return res.status(400).json({ error: 'Auswertung nur für Neukundengewinnungs-Projekte.' });

  let url = datei_url, name = dateiname;
  if (dokument_id) {
    const { data: d } = await supabase.from('talentone_kunden_dokumente').select('datei_url, dateiname').eq('id', dokument_id).maybeSingle();
    if (!d) return res.status(404).json({ error: 'Dokument nicht gefunden.' });
    url = d.datei_url; name = name || d.dateiname;
  }
  try {
    const payload = await erzeugeVorschlag({ base64: fileData, fileType, dateiname: name, datei_url: url });
    await speichereVorschlag(job.id, payload);
    res.json({ ok: true, neukunden_vorschlag: payload });
  } catch (e) {
    if (e.code === 'kein_text') return res.status(422).json({ error: 'kein_text', hinweis: `Aus „${name || 'der Datei'}" ließ sich kein Text lesen — vermutlich ein Scan ohne Textebene. Bitte ein durchsuchbares PDF/DOCX hochladen oder die Felder manuell pflegen.` });
    if (e.code === 'kein_mapping') return res.status(422).json({ error: 'kein_mapping', hinweis: `Aus „${name || 'der Datei'}" konnten keine Neukunden-Felder erkannt werden.` });
    if (e.code === 'format') return res.status(400).json({ error: e.message });
    console.error('[neukunden-auswerten]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/jobs/:id/neukunden/vorschlag — Vorschlag verwerfen (die Datei bleibt in der Akte).
router.delete('/:id/neukunden/vorschlag', async (req, res) => {
  const { error } = await supabase.from('talentone_jobs')
    .update({ neukunden_vorschlag: null }).eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

/* GET /api/jobs/:id/funnel-stats?range=7|30|all
   Funnel-Trichter aus talentone_funnel_events + Anfragen (nur Neukundengewinnung sinnvoll).
   Besucher = eindeutige pageview-Sessions; je Schritt = eindeutige Sessions; Anfragen aus
   talentone_anfragen im Zeitraum; Conversion + größter Absprung. */
router.get('/:id/funnel-stats', async (req, res) => {
  const jobId = req.params.id;
  const range = ['7', '30', 'all'].includes(req.query.range) ? req.query.range : '30';
  const since = range === 'all' ? null : new Date(Date.now() - Number(range) * 86400000).toISOString();
  try {
    let evq = supabase.from('talentone_funnel_events').select('session_id, event').eq('job_id', jobId);
    if (since) evq = evq.gte('created_at', since);
    const { data: events, error } = await evq;
    if (error) return res.status(500).json({ error: error.message });

    const sessionsPro = {}; // event → Set(session_id)
    for (const e of events || []) { (sessionsPro[e.event] ||= new Set()).add(e.session_id); }
    const anzahl = ev => (sessionsPro[ev]?.size || 0);

    let aq = supabase.from('talentone_anfragen').select('id', { count: 'exact', head: true }).eq('job_id', jobId);
    if (since) aq = aq.gte('created_at', since);
    const { count: anfragen } = await aq;

    const besucher = anzahl('pageview');
    const stufen = [
      { key: 'pageview', label: 'Besucher', sessions: besucher },
      { key: 'schritt_1', label: 'Schritt 1', sessions: anzahl('schritt_1') },
      { key: 'schritt_2', label: 'Schritt 2', sessions: anzahl('schritt_2') },
      { key: 'schritt_3', label: 'Schritt 3', sessions: anzahl('schritt_3') },
      { key: 'schritt_4', label: 'Schritt 4', sessions: anzahl('schritt_4') },
      { key: 'schritt_5', label: 'Schritt 5', sessions: anzahl('schritt_5') },
      { key: 'anfrage', label: 'Anfragen', sessions: anfragen || 0 },
    ];
    // Größter Absprung zwischen aufeinanderfolgenden Stufen (nur dort, wo vorher >0).
    let groesster = null;
    for (let i = 1; i < stufen.length; i++) {
      const prev = stufen[i - 1].sessions, cur = stufen[i].sessions;
      if (prev <= 0) continue;
      const verlust = prev - cur;
      const prozent = Math.round((verlust / prev) * 100);
      if (verlust > 0 && (!groesster || verlust > groesster.verlust)) {
        groesster = { von: stufen[i - 1].label, nach: stufen[i].label, verlust, prozent };
      }
    }
    res.json({
      range, besucher, anfragen: anfragen || 0,
      stufen,
      conversion_prozent: besucher > 0 ? Math.round(((anfragen || 0) / besucher) * 1000) / 10 : null,
      groesster_absprung: groesster,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

/* ═══════════ A4: Strukturierte Kriterien (ko/muss/wunsch) — eigene Spalte ═══════════
   Getrennt vom Alt-Array-Editor (wichtige_kriterien, Vorqual-Feld-Invariante). */

// GET /api/jobs/:id/kriterien — strukturierte Kriterien + Onboarding-Erfüllt-Flag.
router.get('/:id/kriterien', async (req, res) => {
  const { data: job, error } = await supabase.from('talentone_jobs')
    .select('id, wichtige_kriterien_struktur, wichtige_kriterien').eq('id', req.params.id).maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!job) return res.status(404).json({ error: 'Stelle nicht gefunden.' });
  // Fallback: wenn struktur noch leer, aus dem Alt-Array ableiten (nicht persistieren).
  const quelle = job.wichtige_kriterien_struktur ?? job.wichtige_kriterien;
  const kriterien = normalizeKriterienStruktur(quelle);
  // Jüngste Kunden-Änderung (für „zuletzt vom Kunden geändert am …").
  const { data: log } = await supabase.from('talentone_kriterien_log')
    .select('created_at').eq('job_id', req.params.id).eq('von', 'kunde')
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  res.json({ kriterien, erfuellt: kriterienErfuellt(kriterien), log: log ? { kunde_am: log.created_at } : null });
});

// PUT /api/jobs/:id/kriterien — intern (von='nw'); Log in talentone_kriterien_log.
router.put('/:id/kriterien', async (req, res) => {
  const { data: job, error } = await supabase.from('talentone_jobs')
    .select('id, wichtige_kriterien_struktur').eq('id', req.params.id).maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!job) return res.status(404).json({ error: 'Stelle nicht gefunden.' });
  const neu = prepareKriterienStrukturWrite(req.body?.kriterien ?? req.body, 'nw');
  const diff = diffKriterienStruktur(job.wichtige_kriterien_struktur, neu);
  const { error: uErr } = await supabase.from('talentone_jobs')
    .update({ wichtige_kriterien_struktur: neu }).eq('id', job.id);
  if (uErr) return res.status(500).json({ error: uErr.message });
  if (Object.keys(diff).length) {
    await supabase.from('talentone_kriterien_log').insert({ job_id: job.id, von: 'nw', diff });
  }
  res.json({ kriterien: neu, erfuellt: kriterienErfuellt(neu) });
});

export default router;

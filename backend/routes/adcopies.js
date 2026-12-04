import { Router } from 'express';
import { supabase } from '../supabase.js';
import { generateAdCopy, ensureLinkInText, linkFuerSprache, isValidStyle, STYLES, generateHeadlines } from '../adcopies.js';
import { getPublicBaseUrl } from '../branding.js';
import { identitaet } from '../identitaet.js';
import { istSprache, uebersetzeAdcopy } from '../sprachvariante.js';

const router = Router();

// Liefert die aktuell gültige Funnel-URL oder null (wenn kein Funnel oder intern aber nicht veröffentlicht)
// Öffentlicher Link des Funnels DIESER Sprache (Migr. 127) — null, wenn keiner live ist.
async function loadFunnelUrl(job_id, sprache = 'de') {
  const { data: funnel } = await supabase
    .from('talentone_funnels')
    .select('id, veroeffentlicht, extern, extern_url, job_id')
    .eq('job_id', job_id).eq('sprache', sprache)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!funnel) return null;
  if (funnel.extern && funnel.extern_url) return funnel.extern_url;
  if (funnel.veroeffentlicht) {
    // Brand-Domain anhand kunde.agentur
    const { data: job } = await supabase
      .from('talentone_jobs').select('kunde_id').eq('id', funnel.job_id).maybeSingle();
    const { data: kunde } = job ? await supabase
      .from('talentone_kunden').select('agentur').eq('id', job.kunde_id).maybeSingle()
      : { data: null };
    return `${getPublicBaseUrl(kunde?.agentur)}/f/${funnel.id}`;
  }
  return null;
}

/* GET /api/adcopies?job_id=…  */
// ?sprache=pl → nur diese Sprache; ?sprache=alle → alle; ohne Parameter → nur 'de'
// (bestehende Oberflächen erwarten genau eine Ad-Copy je Stil).
router.get('/', async (req, res) => {
  let q = supabase.from('talentone_adcopies').select('*');
  if (req.query.job_id) q = q.eq('job_id', req.query.job_id);
  const sprache = String(req.query.sprache || 'de');
  if (sprache !== 'alle') q = q.eq('sprache', sprache);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  // Stabile Sortierung: emotional → benefit → kompakt
  const order = Object.fromEntries(STYLES.map((s, i) => [s, i]));
  data.sort((a, b) => (order[a.stil] ?? 99) - (order[b.stil] ?? 99));
  res.json({ adcopies: data });
});

async function loadJobAndKunde(job_id) {
  const { data: job, error: jE } = await supabase
    .from('talentone_jobs').select('*').eq('id', job_id).single();
  if (jE || !job) throw new Error('Job nicht gefunden.');
  const { data: kundeEcht } = await supabase
    .from('talentone_kunden').select('*').eq('id', job.kunde_id).single();
  // Anonyme Stelle: neutrale Identität in alle Ad-Copy-Prompts (firmenname, branche).
  return { job, kunde: identitaet(job, kundeEcht) };
}

// Konsistenz: bereits gewählte Bild-Sprüche/Hooks aus vorhandenen (nicht
// archivierten) Creatives ziehen, damit Ad-Copy dieselbe Botschaft weiterführt.
// Die Sprüche stecken im prompt-Text der Creative-Zeile (Overlay-Hook bzw.
// „Wortlaut: …"). Best-effort — kein Schema-Change.
async function loadSpruchKontext(job_id) {
  const { data: creatives = [] } = await supabase
    .from('talentone_creatives')
    .select('prompt, created_at, archiviert')
    .eq('job_id', job_id)
    .neq('archiviert', true)
    .order('created_at', { ascending: false })
    .limit(12);
  const hooks = [];
  const seen = new Set();
  const re = /(?:Hook|Wortlaut)[^:"]*:\s*"([^"]{2,90})"/gi;
  for (const c of creatives || []) {
    const p = c?.prompt || '';
    let m;
    while ((m = re.exec(p)) !== null) {
      const h = m[1].trim();
      const key = h.toLowerCase();
      if (h && !seen.has(key)) { seen.add(key); hooks.push(h); }
    }
    if (hooks.length >= 3) break;
  }
  return hooks.length ? hooks.slice(0, 3).map(h => `- "${h}"`).join('\n') : null;
}

async function generateAndStore({ job, kunde, style, funnelUrl, spruchKontext }) {
  // Bestehende für diesen Style+Job löschen (Replace-Semantik)
  await supabase.from('talentone_adcopies')
    .delete().eq('job_id', job.id).eq('stil', style).eq('sprache', 'de');
  const out = await generateAdCopy({ job, kunde, style, funnelUrl, spruchKontext });
  const { data, error } = await supabase
    .from('talentone_adcopies')
    .insert({ job_id: job.id, stil: out.stil, text: out.text, ueberschriften: out.ueberschriften || [], bearbeitet: false })
    .select().single();
  if (error) throw new Error(error.message);
  return data;
}

/* POST /api/adcopies/generate
   body: { job_id, styles?: Array<'emotional'|'benefit'|'kompakt'>, force?: boolean }
   Generiert die übergebenen Styles parallel. Skipt manuell bearbeitete (bearbeitet=true)
   wenn force !== true. Default: alle 3 Styles. */
router.post('/generate', async (req, res) => {
  const { job_id, styles, force } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  const wanted = Array.isArray(styles) && styles.length
    ? styles.filter(isValidStyle)
    : STYLES.slice();
  if (!wanted.length) return res.status(400).json({ error: 'Keine gültigen Stile angegeben.' });

  try {
    const { job, kunde } = await loadJobAndKunde(job_id);
    const funnelUrl = await loadFunnelUrl(job_id);
    const spruchKontext = await loadSpruchKontext(job_id);

    // Bestehende laden (für Skip-Logik)
    const { data: existing = [] } = await supabase
      .from('talentone_adcopies').select('*').eq('job_id', job_id).eq('sprache', 'de');

    const skipped = [];
    const toGenerate = wanted.filter(s => {
      const cur = existing.find(e => e.stil === s);
      if (cur?.bearbeitet && !force) {
        skipped.push({ stil: s, reason: 'manuell bearbeitet — force erforderlich' });
        return false;
      }
      return true;
    });

    const results = await Promise.allSettled(
      toGenerate.map(s => generateAndStore({ job, kunde, style: s, funnelUrl, spruchKontext }))
    );
    const generated = results.filter(r => r.status === 'fulfilled').map(r => r.value);
    const errors = results
      .map((r, i) => r.status === 'rejected' ? { stil: toGenerate[i], error: r.reason.message } : null)
      .filter(Boolean);

    res.status(201).json({ adcopies: generated, skipped, errors });
  } catch (err) {
    console.error('[adcopies/generate]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* POST /api/adcopies/:id/regenerate — generiert nur diesen einen Eintrag neu (Style bleibt) */
router.post('/:id/regenerate', async (req, res) => {
  try {
    const { data: existing, error: e1 } = await supabase
      .from('talentone_adcopies').select('*').eq('id', req.params.id).single();
    if (e1 || !existing) return res.status(404).json({ error: 'Ad-Copy nicht gefunden.' });
    // Generator schreibt Deutsch — eine Sprachfassung entsteht nur über „Übersetzen".
    if ((existing.sprache || 'de') !== 'de') return res.status(409).json({ error: 'Sprachfassung bitte über „Übersetzen“ neu erzeugen (Neu-Generieren schreibt Deutsch).' });
    const { job, kunde } = await loadJobAndKunde(existing.job_id);
    const funnelUrl = await loadFunnelUrl(existing.job_id, 'de');
    const spruchKontext = await loadSpruchKontext(existing.job_id);
    const out = await generateAdCopy({ job, kunde, style: existing.stil, funnelUrl, spruchKontext });
    const { data, error } = await supabase
      .from('talentone_adcopies')
      .update({ text: out.text, ueberschriften: out.ueberschriften || [], bearbeitet: false })
      .eq('id', existing.id)
      .select().single();
    if (error) return res.status(500).json({ error: error.message });
    res.status(200).json({ adcopy: data });
  } catch (err) {
    console.error('[adcopies/regenerate]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* POST /api/adcopies/manuell  body: { job_id, stil, text, headline, beschreibung }
   Manuell erfasste Ad-Copy (extern getextet) — NUR für Neukundengewinnungs-Jobs.
   Headline + Beschreibung werden im bestehenden string[]-Format in `ueberschriften`
   abgelegt: [0] = Headline, [1] = Beschreibung. So bleibt das Format identisch zur
   Recruiting-Strecke (dort mehrere Headline-Strings), Leser müssen nichts umbauen. */
router.post('/manuell', async (req, res) => {
  const { job_id, stil, text, headline, beschreibung } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  try {
    const { job } = await loadJobAndKunde(job_id);
    if (job.projekttyp !== 'neukundengewinnung') {
      return res.status(400).json({ error: 'Manuelle Ad-Copies nur für Neukundengewinnungs-Jobs.' });
    }
    const ueberschriften = [String(headline || '').trim(), String(beschreibung || '').trim()];
    const { data, error } = await supabase.from('talentone_adcopies').insert({
      job_id,
      stil: String(stil || '').trim() || null,
      text: String(text || '').trim(),
      ueberschriften,
      bearbeitet: true,
    }).select().single();
    if (error) return res.status(500).json({ error: error.message });
    res.status(201).json({ adcopy: data });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

/* PATCH /api/adcopies/:id  body: { text, stil?, headline?, beschreibung? }
   Recruiting sendet nur { text } → Verhalten unverändert. Manuelle Neukunden-Copies
   senden zusätzlich stil/headline/beschreibung; ueberschriften wird dann als
   [Headline, Beschreibung] gesetzt. bearbeitet=true. */
router.patch('/:id', async (req, res) => {
  const { text, stil, headline, beschreibung, ueberschriften } = req.body || {};
  if (typeof text !== 'string') return res.status(400).json({ error: 'text ist Pflicht.' });
  const patch = { text, bearbeitet: true };
  if (typeof stil === 'string') patch.stil = stil.trim() || null;
  if (headline !== undefined || beschreibung !== undefined) {
    patch.ueberschriften = [String(headline || '').trim(), String(beschreibung || '').trim()];
  }
  // Sprachvarianten-Editor: komplette Überschriften-Liste (Reihenfolge bleibt).
  if (Array.isArray(ueberschriften)) patch.ueberschriften = ueberschriften.map(u => String(u ?? '').trim()).slice(0, 5);
  const { data, error } = await supabase
    .from('talentone_adcopies')
    .update(patch)
    .eq('id', req.params.id)
    .select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ adcopy: data });
});

router.delete('/:id', async (req, res) => {
  const { error } = await supabase.from('talentone_adcopies').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

/* POST /api/adcopies/update-links body: { job_id } — Funnel-URL in alle Texte injizieren/erneuern.
   - Ersetzt [Funnel-Link wird ergänzt] durch die aktuelle URL
   - Ersetzt vorhandene andere URL durch die neue
   - Hängt CTA-Zeile an wenn weder Platzhalter noch URL vorhanden
   Returns: { updated: <n>, skipped: <n>, funnel_url } */
router.post('/update-links', async (req, res) => {
  const { job_id } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });

  try {
    // Je Sprache der eigene Funnel: DE-Copies → DE-Funnel, PL-Copies → PL-Funnel.
    // Ohne PL-Funnel behalten PL-Copies den Platzhalter (nie den DE-Link).
    const urls = { de: await loadFunnelUrl(job_id, 'de'), pl: await loadFunnelUrl(job_id, 'pl') };
    if (!urls.de && !urls.pl) return res.status(400).json({ error: 'Kein Funnel-Link verfügbar — bitte erst Funnel anlegen oder externe URL eintragen.' });

    const { data: list = [] } = await supabase.from('talentone_adcopies').select('*').eq('job_id', job_id);
    let updated = 0, skipped = 0;
    const je_sprache = {};
    for (const a of list) {
      const sp = a.sprache || 'de';
      const st = (je_sprache[sp] ||= { funnel_url: urls[sp] || null, updated: 0, skipped: 0 });
      const fremde = Object.entries(urls).filter(([k]) => k !== sp).map(([, u]) => u);
      const nextText = linkFuerSprache(a.text || '', urls[sp] || null, fremde, sp);
      if (nextText === a.text) { skipped++; st.skipped++; continue; }
      const { error } = await supabase
        .from('talentone_adcopies').update({ text: nextText }).eq('id', a.id);
      if (!error) { updated++; st.updated++; }
    }
    res.json({ updated, skipped, funnel_url: urls.de, je_sprache });
  } catch (err) {
    console.error('[update-links]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* POST /api/adcopies/uebersetzen  body: { job_id, sprache='pl', force? }
   Übersetzt alle DE-Ad-Copies der Stelle in eine eigene Variante (sprache + original_id).
   Vorhandene, manuell bearbeitete Übersetzungen bleiben ohne force stehen. Verknüpft
   danach PL-Creatives mit der passenden PL-Ad-Copy (über die DE-Zuordnung). */
router.post('/uebersetzen', async (req, res) => {
  const { job_id, sprache = 'pl', force } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  if (!istSprache(sprache)) return res.status(400).json({ error: `Sprache „${sprache}" wird nicht unterstützt.` });
  try {
    const { job, kunde } = await loadJobAndKunde(job_id);
    const { data: alle = [] } = await supabase.from('talentone_adcopies').select('*').eq('job_id', job_id);
    const de = alle.filter(a => (a.sprache || 'de') === 'de');
    if (!de.length) return res.status(400).json({ error: 'Keine deutschen Ad-Copies vorhanden.' });
    const kontext = { firmenname: kunde?.firmenname || '', stelle: job?.stelle || '', region: job?.region || '' };
    // Link der Übersetzung: Funnel der Zielsprache, sonst Platzhalter (nie der DE-Link).
    const deUrl = await loadFunnelUrl(job_id, 'de');
    const zielUrl = await loadFunnelUrl(job_id, sprache);
    const skipped = [], errors = [], ergebnis = [];
    await Promise.all(de.map(async (a) => {
      const vorhanden = alle.find(x => x.original_id === a.id && x.sprache === sprache);
      if (vorhanden?.bearbeitet && !force) { skipped.push({ id: a.id, stil: a.stil, reason: 'Übersetzung manuell bearbeitet — force erforderlich' }); return; }
      try {
        const out = await uebersetzeAdcopy({ adcopy: a, sprache, kontext });
        const row = { text: linkFuerSprache(out.text, zielUrl, [deUrl], sprache), ueberschriften: out.ueberschriften, bearbeitet: false };
        const q = vorhanden
          ? supabase.from('talentone_adcopies').update(row).eq('id', vorhanden.id)
          : supabase.from('talentone_adcopies').insert({ ...row, job_id, stil: a.stil, sprache, original_id: a.id });
        const { data, error } = await q.select().single();
        if (error) throw new Error(error.message);
        ergebnis.push(data);
      } catch (err) { errors.push({ id: a.id, stil: a.stil, error: err.message }); }
    }));
    // PL-Creatives ohne Ad-Copy-Zuordnung: Zuordnung des DE-Originals übernehmen.
    const map = Object.fromEntries(ergebnis.map(p => [p.original_id, p.id]));
    const { data: plCreatives = [] } = await supabase.from('talentone_creatives').select('id, original_id, adcopy_id')
      .eq('job_id', job_id).eq('sprache', sprache).is('adcopy_id', null).not('original_id', 'is', null);
    if (plCreatives.length) {
      const { data: originale = [] } = await supabase.from('talentone_creatives').select('id, adcopy_id').in('id', plCreatives.map(c => c.original_id));
      for (const c of plCreatives) {
        const deAc = originale.find(o => o.id === c.original_id)?.adcopy_id;
        if (deAc && map[deAc]) await supabase.from('talentone_creatives').update({ adcopy_id: map[deAc] }).eq('id', c.id);
      }
    }
    res.status(201).json({ adcopies: ergebnis, skipped, errors });
  } catch (err) {
    console.error('[adcopies/uebersetzen]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ───────────────────── Headlines / Überschriften ─────────────────────
   Werden in talentone_jobs.formdata_komplett.headlines persistiert
   (kein Schema-Change nötig). */

/* GET /api/adcopies/headlines?job_id=… */
router.get('/headlines', async (req, res) => {
  const { job_id } = req.query || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  const { data: job, error } = await supabase
    .from('talentone_jobs').select('formdata_komplett').eq('id', job_id).maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  const headlines = Array.isArray(job?.formdata_komplett?.headlines)
    ? job.formdata_komplett.headlines
    : [];
  res.json({ headlines });
});

/* POST /api/adcopies/headlines/generate  body: { job_id }
   Generiert 5 frische Headlines via Claude + persistiert sie. */
router.post('/headlines/generate', async (req, res) => {
  const { job_id } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  try {
    const { data: job, error: jE } = await supabase
      .from('talentone_jobs').select('*').eq('id', job_id).single();
    if (jE || !job) return res.status(404).json({ error: 'Job nicht gefunden.' });
    const { data: kundeEcht } = await supabase
      .from('talentone_kunden').select('*').eq('id', job.kunde_id).single();
    const kunde = identitaet(job, kundeEcht);

    const headlines = await generateHeadlines({ job, kunde });

    // In formdata_komplett.headlines speichern
    const merged = { ...(job.formdata_komplett || {}), headlines };
    await supabase.from('talentone_jobs')
      .update({ formdata_komplett: merged })
      .eq('id', job_id);

    res.json({ headlines });
  } catch (err) {
    console.error('[adcopies/headlines]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* PATCH /api/adcopies/headlines  body: { job_id, headlines: [...] }
   Speichert manuell editierte Headlines. */
router.patch('/headlines', async (req, res) => {
  const { job_id, headlines } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  if (!Array.isArray(headlines)) return res.status(400).json({ error: 'headlines muss ein Array sein.' });
  const clean = headlines.map(h => String(h || '').slice(0, 80)).slice(0, 10);
  try {
    const { data: job } = await supabase
      .from('talentone_jobs').select('formdata_komplett').eq('id', job_id).maybeSingle();
    const merged = { ...(job?.formdata_komplett || {}), headlines: clean };
    const { error } = await supabase.from('talentone_jobs')
      .update({ formdata_komplett: merged })
      .eq('id', job_id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ headlines: clean });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;

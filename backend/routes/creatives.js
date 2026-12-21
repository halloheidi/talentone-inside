import { Router } from 'express';
import { supabase } from '../supabase.js';
import { isAdminEmail } from '../team.js';
import { generateReelFromCreative, generateReelLayered } from '../reel-ffmpeg.js';
import {
  generateMotivVorschlaege,
  generateMotivVorschlaegeV2,
  generateSzenenKomposition,
  generateSpruchVorschlaege,
  verbessereSpruch,
  generateVariant,
  generateGezielteAenderung,
  deriveStoryFromFeed,
  neuerHookAusWunsch,
  willLogoImMotiv,
  deleteFromStorage,
  STORAGE_BUCKET as CREATIVES_BUCKET,
} from '../imagegen.js';
import { uploadBuffer, extFromMime, safeFilenameStem, fetchAsBuffer, createSignedUploadUrl } from '../storage.js';
import { generateOverlays } from '../overlay-renderer.js';
import { makeTransparent, composeLogoOverlay } from '../logo.js';
import { UnsupportedImageError } from '../imageops.js';
import { LAYOUT_VORLAGEN, istLayoutVorlage, buildSlotDefaults, pruefeSlotTexteWarnung, renderLayoutVorlage, renderLayoutLayerBuffer } from '../layout-vorlagen.js';
import { TEXT_STILE, renderTextOverlay, platziereHook, schaetzeHookBox, boxUeberlappt } from '../text-overlay.js';
import { getOrCreateFreisteller, freistellerVerfuegbar } from '../bg-removal.js';
import { blockDefs, catalogKey, defaultPositionen, mergePositionen, transponierePositionen, safeFrac } from '../text-bloecke.js';
import { pickFillColor, ciRollen, TITLE_SHADOW, fotoDimAlpha } from '../creative-ci.js';
import { higgsfieldKonfiguriert } from '../higgsfield.js';
import { erzeugeAnimiertesCreative } from '../animate.js';
import { identitaet } from '../identitaet.js';
import { SPRACHEN, istSprache, uebersetzeFelder, liesUndUebersetzeKi, entferneTexteAusBild, laengenWarnungen, findeGesichter, textSchluessel, aufZeilen } from '../sprachvariante.js';
import { registriereLaufTyp, starteLauf, aktiverLauf, letzterLauf, aktualisiereLauf, beendeLauf, fuehreAus, istBeendet } from '../laeufe.js';
import { ladeAusgangslage, entwirfMotive, normalisiereMotiv, renderMotiv, EA_FORMATE, verbessereFoto, erzeugeKiBild } from '../eigene-anzeige.js';
import { fotoFreigabe, ermittleFarben } from '../eigene-anzeige.js';
import { KONZEPT_REIHENFOLGE, liesBildtexte, erzeugeFlaeche, setzeFusszeile, pruefeBild } from '../konzept-nachbau.js';
import { faktenliste, pruefeZahlen } from '../konzept-fakten.js';
import { normalizeImageForStorage } from '../imageops.js';
import { anzeigeOrt } from '../identitaet.js';
import { randomUUID } from 'node:crypto';

// Lädt den Kunden eines Jobs und wendet die neutrale Identität an, falls die Stelle anonym ist.
// EINE Quelle für alle Creative-/Overlay-/Prompt-Stellen — so leakt keine echte Kundenidentität
// in anonyme Stellen. Voraussetzung: `job` wurde mit Spalte `anonym` geladen.
async function ladeIdentitaet(job) {
  if (!job?.kunde_id) return null;
  const { data: kundeEcht } = await supabase.from('talentone_kunden').select('*').eq('id', job.kunde_id).maybeSingle();
  return identitaet(job, kundeEcht);
}

// ─────────────── Logo-Layer neu rendern (geteilt) ───────────────
// Kern des Logo-Tauschs: Basisbild + AKTUELLES Logo neu kompositieren, ohne das
// KI-Bild neu zu generieren. Genutzt von PATCH /:id/logo-position (einzeln,
// mit neuer Position) UND von POST /logo-refresh (Batch, mit gespeicherter
// Position). Ein Creative ist nur tauschbar, wenn bild_ohne_logo_url existiert.

// Holt das transparente Logo des Kunden — bevorzugt aus logo_transparent_url,
// sonst on-the-fly aus logo_url und (best-effort) persistiert. Einmal pro Batch
// aufrufen, dann fuer alle Creatives wiederverwenden.
async function resolveTransparentLogo(kunde) {
  if (kunde.logo_transparent_url) {
    try { return (await fetchAsBuffer(kunde.logo_transparent_url)).buffer; }
    catch (err) { console.warn('[logo-refresh] transparent-URL nicht ladbar, regeneriere:', err.message); }
  }
  const { buffer: origBuf } = await fetchAsBuffer(kunde.logo_url);
  const transparent = await makeTransparent(origBuf);
  // Bei anonymer Identität NICHT in die echte Kundenzeile zurückschreiben (würde das echte
  // Kundenlogo überschreiben) — on-the-fly verwenden.
  if (!kunde._anonym) {
    try {
      const path = `${kunde.id}/transparent-${Date.now()}.png`;
      const publicUrl = await uploadBuffer({ bucket: 'talentone-logos', path, buffer: transparent, contentType: 'image/png' });
      await supabase.from('talentone_kunden').update({ logo_transparent_url: publicUrl }).eq('id', kunde.id);
    } catch (err) { console.warn('[logo-refresh] transparent-Upload skip:', err.message); }
  }
  return transparent;
}

// Rendert EIN Bild-Creative neu (Basis + transparentes Logo an position),
// ersetzt bild_url in-place, loescht das alte Bild. position: gespeicherte
// logo_position oder null (=> Default oben rechts). Gibt die neue Row zurueck.
async function relogoBildCreative(existing, transparentLogo) {
  const base = await fetchAsBuffer(existing.bild_ohne_logo_url);
  const composed = await composeLogoOverlay(base.buffer, transparentLogo, existing.logo_position || {}, { weisseFlaeche: existing.logo_weisse_flaeche !== false });
  const path = `${existing.job_id}/${existing.format}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
  const newUrl = await uploadBuffer({ bucket: CREATIVES_BUCKET, path, buffer: composed, contentType: 'image/png' });

  const { data: updated, error: uErr } = await supabase.from('talentone_creatives')
    .update({ bild_url: newUrl }).eq('id', existing.id).select().single();
  if (uErr) throw new Error(uErr.message);

  // Altes Bild aufraeumen — aber nie das Basisbild (das brauchen wir weiter).
  const oldUrl = existing.bild_url;
  if (oldUrl && oldUrl !== existing.bild_ohne_logo_url && oldUrl !== newUrl) {
    await deleteFromStorage(oldUrl).catch(() => {});
  }
  return updated;
}

// Overlay-Modus (typ='overlay'): kein Basisbild — das HTML/Playwright-Overlay
// wird neu gerendert (nutzt kunde.logo_url live). Hook steckt im prompt-String
// ("Overlay · Hook: \"…\""); Benefits werden nicht persistiert -> best effort.
async function relogoOverlayCreative(existing, job, kunde) {
  const hook = (existing.prompt || '').match(/Hook:\s*"([^"]*)"/)?.[1] || '';
  const fmt = existing.format === 'story' ? '9:16' : existing.format === 'feed' ? '4:5' : '1:1';
  const overlays = await generateOverlays({ job, kunde, spruch: hook, benefits: null, formats: [fmt] });
  const match = overlays.find(o => o.format === fmt) || overlays[0];
  if (!match?.bild_url) throw new Error('Overlay-Render lieferte kein Bild.');

  const { data: updated, error: uErr } = await supabase.from('talentone_creatives')
    .update({ bild_url: match.bild_url }).eq('id', existing.id).select().single();
  if (uErr) throw new Error(uErr.message);

  const oldUrl = existing.bild_url;
  if (oldUrl && oldUrl !== match.bild_url) await deleteFromStorage(oldUrl).catch(() => {});
  return updated;
}

const router = Router();

const VALID_FORMATS = new Set(['quadrat', 'feed', 'story', 'sonstiges']);
const VALID_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const VALID_VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime']);

// Format aus Pixel-Dimensionen ableiten (für Video-Direct-Uploads misst der Browser
// Breite/Höhe und schickt sie mit). Richtwerte: 9:16≈0.56, 4:5=0.8, 1:1=1.0.
function formatFromDimensions(w, h) {
  const bw = Number(w), bh = Number(h);
  if (!bw || !bh) return null;
  const r = bw / bh;
  if (r <= 0.65) return 'story';
  if (r <= 0.92) return 'feed';
  if (r <= 1.15) return 'quadrat';
  return 'sonstiges';
}

/* In-Memory-Map für die jüngste Generation-Fehlermeldung pro Job.
   Frontend pollt /api/creatives und bekommt last_generation_error mit, um
   einen klaren Fehler anzuzeigen statt endlos zu warten. */
const lastGenError = new Map(); // job_id -> { error, friendly, ts }

// Nimmt einen Error ODER einen String — die Aufrufer unten uebergeben beides.
function friendlyOpenAIError(raw) {
  // Unser eigener Normalisierungs-Fehler bringt die Nutzer-Meldung schon mit.
  if (raw instanceof UnsupportedImageError) return raw.userMessage;

  const s = String(raw?.message || raw || '').toLowerCase();
  if (s.includes('invalid_image') || s.includes('invalid image') || s.includes('unsupported image')) {
    // Sollte nach der Normalisierung in imageops.js nicht mehr auftreten:
    // HEIC/CMYK/Uebergroesse werden vor dem Upload abgefangen. Wenn OpenAI das
    // Bild trotzdem ablehnt, ist die Datei selbst defekt — "nochmal probieren"
    // waere hier ein falscher Rat.
    return 'Ein Referenzbild wurde von OpenAI abgelehnt. Format und Größe werden vor dem Upload automatisch konvertiert — die Datei ist daher vermutlich beschädigt. Bitte das Referenzbild austauschen.';
  }
  if (s.includes('billing_hard_limit_reached') || s.includes('billing limit') || s.includes('billing_hard_limit')) {
    return 'OpenAI-Budget aufgebraucht — bitte im Dashboard das Spending-Limit erhöhen (platform.openai.com → Settings → Limits).';
  }
  if (s.includes('insufficient_quota')) {
    return 'OpenAI-Guthaben aufgebraucht — bitte im Dashboard nachladen.';
  }
  if (s.includes('invalid_api_key') || s.includes('incorrect api key') || s.includes('401')) {
    return 'OpenAI-API-Key ungültig — bitte im Backend-ENV prüfen.';
  }
  if (s.includes('rate_limit') || s.includes('429')) {
    return 'OpenAI-Rate-Limit erreicht — bitte 1–2 Minuten warten und nochmal probieren.';
  }
  if (s.includes('content_policy') || s.includes('safety system')) {
    return 'OpenAI hat den Prompt aus Content-Policy-Gründen abgelehnt — bitte Motiv anpassen.';
  }
  if (s.includes('timeout') || s.includes('etimedout')) {
    return 'OpenAI-Anfrage hat zu lange gedauert (Timeout) — bitte erneut probieren.';
  }
  if (s.includes('storage') || s.includes('supabase')) {
    return 'Bild wurde generiert, konnte aber nicht gespeichert werden — Storage-Bucket prüfen.';
  }
  // Fallback: erste paar Worte der Original-Meldung anzeigen
  return `Fehler bei der Bildgenerierung: ${String(raw?.message || raw || '').slice(0, 180)}`;
}

export function recordGenError(jobId, rawError) {
  if (!jobId) return;
  lastGenError.set(jobId, {
    error: String(rawError?.message || rawError || '').slice(0, 500),
    friendly: friendlyOpenAIError(rawError),
    ts: Date.now(),
  });
}
export function clearGenError(jobId) {
  if (jobId) lastGenError.delete(jobId);
}
export function getGenError(jobId) {
  return jobId ? lastGenError.get(jobId) || null : null;
}

/* POST /api/creatives/upload  body: { job_id, files: [{ fileData, fileName, contentType, format }] }
   Lädt N fertige Creatives (Bilder/Videos) hoch — gleicher Bucket, gleiche Galerie wie generierte.
   Markiert sie via quelle='upload' damit das Frontend ein "Hochgeladen"-Badge zeigen kann. */
router.post('/upload', async (req, res) => {
  const { job_id, files } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  if (!Array.isArray(files) || files.length === 0) return res.status(400).json({ error: 'Keine Dateien übergeben.' });

  const inserted = [];
  const errors = [];

  for (const [i, f] of files.entries()) {
    try {
      if (!f?.fileData || !f?.contentType) {
        errors.push({ index: i, error: 'fileData / contentType fehlt.' });
        continue;
      }
      const ct = String(f.contentType).toLowerCase();
      const isImage = VALID_IMAGE_MIMES.has(ct);
      const isVideo = VALID_VIDEO_MIMES.has(ct);
      if (!isImage && !isVideo) {
        errors.push({ index: i, error: `Nicht unterstützter Typ: ${ct}` });
        continue;
      }
      const format = VALID_FORMATS.has(f.format) ? f.format : 'sonstiges';
      const typ = isVideo ? 'video' : 'bild';
      const ext = extFromMime(ct, isVideo ? 'mp4' : 'png');
      const stem = safeFilenameStem(f.fileName);
      const path = `${job_id}/${format}-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${stem}.${ext}`;

      const buffer = Buffer.from(f.fileData, 'base64');
      const bildUrl = await uploadBuffer({ bucket: CREATIVES_BUCKET, path, buffer, contentType: ct });

      const baseRow = { job_id, format, typ, bild_url: bildUrl, status: 'fertig', prompt: null };

      // Erst mit quelle='upload' versuchen — wenn Spalte fehlt, Fallback ohne quelle
      let { data, error: insErr } = await supabase
        .from('talentone_creatives')
        .insert({ ...baseRow, quelle: 'upload' })
        .select().single();
      if (insErr && /column.*quelle.*does not exist|could not find.*quelle/i.test(insErr.message)) {
        console.warn('[creatives/upload] quelle-Spalte fehlt — Fallback ohne quelle. Bitte SQL-Migration anwenden.');
        const retry = await supabase.from('talentone_creatives').insert(baseRow).select().single();
        data = retry.data;
        insErr = retry.error;
      }

      if (insErr) {
        console.error(`[creatives/upload] DB-Insert fehlgeschlagen für ${f.fileName}:`, insErr.message);
        errors.push({ index: i, error: insErr.message });
        continue;
      }
      inserted.push(data);
    } catch (err) {
      console.error(`[creatives/upload] Datei ${i} (${f?.fileName}) fehlgeschlagen:`, err.message);
      errors.push({ index: i, error: err.message });
    }
  }

  if (inserted.length === 0) {
    return res.status(500).json({ error: 'Kein Creative konnte gespeichert werden.', details: errors });
  }
  res.status(201).json({ creatives: inserted, errors: errors.length ? errors : undefined });
});

/* POST /api/creatives/upload-url  body: { job_id, fileName, contentType }
   Liefert eine signierte Upload-URL, mit der der Browser große Dateien (Video-Reels)
   DIREKT in den Bucket lädt — ohne Umweg über den Backend-Container (umgeht das JSON-Body-Limit).
   Danach meldet der Client die Metadaten über POST /register. */
router.post('/upload-url', async (req, res) => {
  try {
    const { job_id, fileName, contentType } = req.body || {};
    if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
    const ct = String(contentType || '').toLowerCase();
    const isVideo = VALID_VIDEO_MIMES.has(ct);
    if (!isVideo && !VALID_IMAGE_MIMES.has(ct)) {
      return res.status(400).json({ error: `Nicht unterstützter Typ: ${ct || '(leer)'}` });
    }
    const ext = extFromMime(ct, isVideo ? 'mp4' : 'png');
    const stem = safeFilenameStem(fileName);
    const path = `${job_id}/${isVideo ? 'video' : 'bild'}-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${stem}.${ext}`;
    const signed = await createSignedUploadUrl({ bucket: CREATIVES_BUCKET, path });
    if (!signed?.signedUrl) return res.status(502).json({ error: 'Signierte Upload-URL konnte nicht erstellt werden.' });
    res.json(signed); // { signedUrl, token, path, publicUrl }
  } catch (err) {
    console.error('[creatives/upload-url]', err.message);
    res.status(500).json({ error: err.message || 'Upload-URL fehlgeschlagen.' });
  }
});

/* POST /api/creatives/register  body: { job_id, path, contentType, format?, breite?, hoehe? }
   Trägt ein per Direct-Upload hochgeladenes Creative in die Galerie ein. Bei Video wird das
   Format bevorzugt aus den (im Browser gemessenen) Dimensionen abgeleitet, sonst aus der Auswahl. */
router.post('/register', async (req, res) => {
  try {
    const { job_id, path, contentType, format: formatIn, breite, hoehe } = req.body || {};
    if (!job_id || !path) return res.status(400).json({ error: 'job_id und path sind Pflicht.' });
    if (!String(path).startsWith(`${job_id}/`)) return res.status(400).json({ error: 'Pfad passt nicht zum Job.' });
    const ct = String(contentType || '').toLowerCase();
    const isVideo = VALID_VIDEO_MIMES.has(ct);
    const isImage = VALID_IMAGE_MIMES.has(ct);
    if (!isVideo && !isImage) return res.status(400).json({ error: `Nicht unterstützter Typ: ${ct || '(leer)'}` });

    const fromDims = formatFromDimensions(breite, hoehe);
    const format = (isVideo && fromDims) ? fromDims
      : (VALID_FORMATS.has(formatIn) ? formatIn : (fromDims || 'sonstiges'));
    const typ = isVideo ? 'video' : 'bild';
    const bildUrl = `${process.env.SUPABASE_URL}/storage/v1/object/public/${CREATIVES_BUCKET}/${path}`;
    const baseRow = { job_id, format, typ, bild_url: bildUrl, status: 'fertig', prompt: null };

    let { data, error: insErr } = await supabase
      .from('talentone_creatives')
      .insert({ ...baseRow, quelle: 'upload' })
      .select().single();
    if (insErr && /column.*quelle.*does not exist|could not find.*quelle/i.test(insErr.message)) {
      const retry = await supabase.from('talentone_creatives').insert(baseRow).select().single();
      data = retry.data; insErr = retry.error;
    }
    if (insErr) {
      console.error('[creatives/register] DB-Insert fehlgeschlagen:', insErr.message);
      return res.status(500).json({ error: insErr.message });
    }
    res.status(201).json({ creative: data });
  } catch (err) {
    console.error('[creatives/register]', err.message);
    res.status(500).json({ error: err.message || 'Registrierung fehlgeschlagen.' });
  }
});

/* GET /api/creatives?job_id=…&archived=true — Galerie für ein Projekt.
   Default: NUR aktive Creatives (archiviert=false). Mit `archived=true` als
   Query-Parameter werden ausschließlich archivierte zurückgegeben — Basis für
   die Archiv-Ansicht.
   Liefert zusätzlich last_generation_error, damit das Frontend Polling-Failures
   sieht ohne separates Endpoint. */
router.get('/', async (req, res) => {
  const archivedOnly = String(req.query.archived || '').toLowerCase() === 'true';
  let q = supabase.from('talentone_creatives').select('*').order('created_at', { ascending: false });
  if (req.query.job_id) q = q.eq('job_id', req.query.job_id);
  q = q.eq('archiviert', archivedOnly);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });

  // parent_created_at anreichern — fuer den Hinweis "ersetzt Version vom [Datum]"
  // bei gezielt geaenderten Versionen. Der Parent kann archiviert (also nicht in
  // dieser Liste) sein, daher separat nachladen.
  const parentIds = [...new Set((data || []).map(c => c.parent_id).filter(Boolean))];
  let parentMap = {};
  if (parentIds.length) {
    const { data: parents } = await supabase.from('talentone_creatives')
      .select('id, created_at').in('id', parentIds);
    parentMap = Object.fromEntries((parents || []).map(p => [p.id, p.created_at]));
  }
  const creatives = (data || []).map(c => ({
    ...c,
    parent_created_at: c.parent_id ? (parentMap[c.parent_id] || null) : null,
  }));

  res.json({
    creatives,
    last_generation_error: req.query.job_id ? getGenError(req.query.job_id) : null,
  });
});

/* POST /api/creatives/clear-error — Frontend bestätigt Anzeige des Fehlers,
   damit er nicht beim nächsten Generierungsstart noch übrig ist. */
router.post('/clear-error', (req, res) => {
  const { job_id } = req.body || {};
  if (job_id) clearGenError(job_id);
  res.json({ ok: true });
});

/* POST /api/creatives/motiv-vorschlaege  body: { job_id }
   Liefert 3 KI-Motiv-Vorschläge für den Job. */
router.post('/motiv-vorschlaege', async (req, res) => {
  const { job_id } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  try {
    const { data: job, error: jE } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).single();
    if (jE || !job) return res.status(404).json({ error: 'Job nicht gefunden.' });
    const kunde = await ladeIdentitaet(job);
    const motive = await generateMotivVorschlaege(job, kunde);
    res.json({ motive });
  } catch (err) {
    console.error('[motiv-vorschlaege]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/creatives/v2/motiv-vorschlaege — Creative-Wizard V2 (Fachmotiv-Sperre).
   Eigener Prompt; der Alt-Endpoint /motiv-vorschlaege bleibt unverändert. */
router.post('/v2/motiv-vorschlaege', async (req, res) => {
  const { job_id } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  try {
    const { data: job, error: jE } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).single();
    if (jE || !job) return res.status(404).json({ error: 'Job nicht gefunden.' });
    const kunde = await ladeIdentitaet(job);
    const { motive, hinweis } = await generateMotivVorschlaegeV2(job, kunde);
    res.json({ motive, hinweis });
  } catch (err) {
    console.error('[v2-motiv-vorschlaege]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/creatives/spruch-vorschlaege
   body: { job_id, bild_url?, kontext_hinweis?, motiv? }
   Liefert 4 Headlines. Wenn bild_url gesetzt: Claude Vision analysiert
   das Bild und schlägt szenen-passende Sprüche vor.
   Akzeptiert auch bild_url als talentone_referenzbilder.id (UUID) → wir
   schlagen die bild_url dann selber nach. */
router.post('/spruch-vorschlaege', async (req, res) => {
  const { job_id, bild_url, referenzbild_id, kontext_hinweis, motiv } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  try {
    const { data: job, error: jE } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).single();
    if (jE || !job) return res.status(404).json({ error: 'Job nicht gefunden.' });
    const kunde = await ladeIdentitaet(job);

    // Wenn nur eine Referenzbild-ID kam, URL nachschlagen
    let resolvedBildUrl = bild_url || null;
    if (!resolvedBildUrl && referenzbild_id) {
      const { data: ref } = await supabase
        .from('talentone_referenzbilder').select('bild_url').eq('id', referenzbild_id)
        .neq('kunde_freigabe', 'nein').maybeSingle();  // vom Kunden gesperrte Fotos nie an KI
      resolvedBildUrl = ref?.bild_url || null;
    }

    const sprueche = await generateSpruchVorschlaege(job, kunde, {
      bildUrl: resolvedBildUrl,
      kontextHinweis: kontext_hinweis,
      motiv,
    });
    res.json({ sprueche, used_vision: !!resolvedBildUrl });
  } catch (err) {
    console.error('[spruch-vorschlaege]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/creatives/spruch-verbessern  body: { job_id, spruch }
   Liefert 3 verbesserte Varianten eines bestehenden Spruchs. */
router.post('/spruch-verbessern', async (req, res) => {
  const { job_id, spruch } = req.body || {};
  if (!job_id || !spruch?.trim()) return res.status(400).json({ error: 'job_id und spruch sind Pflicht.' });
  try {
    const { data: job, error: jE } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).single();
    if (jE || !job) return res.status(404).json({ error: 'Job nicht gefunden.' });
    const kunde = await ladeIdentitaet(job);
    const varianten = await verbessereSpruch({ spruch, job, kunde });
    res.json({ varianten });
  } catch (err) {
    console.error('[spruch-verbessern]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* Creative-Generierung als DB-Lauf (talentone_laeufe, typ 'creatives').
   Vorbereitung (Validierung, Job/Kunde, Referenzbilder, Stilvorlage) ist eine
   eigene Funktion, damit ein wieder aufgenommener Lauf denselben Kontext aus den
   gespeicherten params neu aufbaut. */
async function bereiteGenerierungVor(body) {
  const { job_id, motiv, varianten = 1, mode = 'ki', personenfoto_id, foto_id, spruch, stilvorlage_id, benefits, logo_auf_kleidung, logo_kleidung_modus, formats, text_stil, ci_farben_strikt } = body || {};
  // Ausgabeformate (Mehrfachauswahl): 1:1 / 4:5 / 9:16. Default = quadrat + story.
  const FORMAT_KEYS = ['quadrat', 'feed', 'story'];
  const selFormats = (Array.isArray(formats) ? formats.filter(f => FORMAT_KEYS.includes(f)) : []);
  const zielFormate = selFormats.length ? [...new Set(selFormats)] : ['quadrat', 'story'];
  // Logo aufs Motiv (Kleidung/Fahrzeug): expliziter Toggle ODER aus dem Motiv erkannt.
  const logoAufKleidung = logo_auf_kleidung === true || willLogoImMotiv(motiv || '');
  // Modus: 'icon' = nur Bildzeichen; sonst 'voll' (komplettes Logo inkl. Schriftzug).
  const logoModus = logo_kleidung_modus === 'icon' ? 'icon' : 'voll';
  console.log(`[generate] body keys=[${Object.keys(body || {}).join(',')}] mode=${mode} job_id=${job_id?.slice(0,8)} personenfoto_id=${personenfoto_id?.slice(0,8) || '–'} foto_id=${foto_id?.slice(0,8) || '–'} varianten=${varianten} spruch="${(spruch||'').slice(0,40)}"`);
  if (!job_id) return { status: 400, error: 'job_id ist Pflicht.' };
  if (!['ki', 'foto', 'overlay'].includes(mode)) return { status: 400, error: 'mode muss "ki", "foto" oder "overlay" sein.' };
  if (mode === 'ki' && !motiv?.trim()) return { status: 400, error: 'motiv ist Pflicht in Modus "ki".' };
  if (mode === 'foto' && !foto_id) return { status: 400, error: 'foto_id ist Pflicht in Modus "foto".' };
  if (mode === 'overlay' && !spruch?.trim()) return { status: 400, error: 'spruch ist Pflicht in Modus "overlay".' };
  const n = Math.min(Math.max(parseInt(varianten, 10) || 1, 1), 3);

  // Job + Kunde vorab laden, damit Validation-Fehler sofort kommen.
  const { data: job, error: jE } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).single();
  if (jE || !job) return { status: 404, error: 'Job nicht gefunden.' };
  const { data: kundeEcht } = await supabase.from('talentone_kunden').select('*').eq('id', job.kunde_id).single();
  // Anonyme Stelle: neutrale Identität statt echtem Kunden in alle Overlays/Prompts/Logo-Platte.
  const kunde = identitaet(job, kundeEcht);

  // Strikte CI-Farben: expliziter Request-Override, sonst Kunden-Default.
  const strikt = (typeof ci_farben_strikt === 'boolean') ? ci_farben_strikt : !!kunde?.ci_farben_strikt;
  const textStil = text_stil || null;

  // Reference-Images zusammenstellen.
  // mode='ki':   Logo (falls vorhanden) zuerst, dann optional Personen-Foto.
  // mode='foto': Logo (falls vorhanden) zuerst, dann VERPFLICHTEND das Hintergrund-Foto.
  const referenceImages = [];
  if (kunde?.logo_url) referenceImages.push({ url: kunde.logo_url, name: 'logo', isLogo: true });

  const refRowId = mode === 'foto' ? foto_id : personenfoto_id;
  if (refRowId) {
    const { data: ref } = await supabase
      .from('talentone_referenzbilder').select('bild_url, beschreibung, kunde_freigabe').eq('id', refRowId).maybeSingle();
    if (ref?.kunde_freigabe === 'nein') {  // vom Kunden gesperrtes Foto nie an KI übergeben
      return { status: 403, error: 'Dieses Foto hat der Kunde gesperrt und darf nicht verwendet werden.' };
    }
    if (ref?.bild_url) referenceImages.push({
      url: ref.bild_url, name: mode === 'foto' ? 'hintergrund' : 'person',
      isLogo: false, beschreibung: ref.beschreibung || null,
    });
  }

  if (mode === 'foto' && !referenceImages.some(r => !r.isLogo)) {
    return { status: 404, error: 'Hintergrund-Foto nicht gefunden.' };
  }

  // Stilvorlage laden (optional). Wenn keine gewählt: default = "Job-Block unten"
  // (die erste aktive nach reihenfolge). Fallback = null → alter Standard-Prompt.
  let stilvorlage = null;
  if (stilvorlage_id) {
    const { data } = await supabase.from('talentone_stilvorlagen')
      .select('*').eq('id', stilvorlage_id).maybeSingle();
    stilvorlage = data || null;
  } else {
    const { data } = await supabase.from('talentone_stilvorlagen')
      .select('*').eq('aktiv', true).order('reihenfolge', { ascending: true }).limit(1).maybeSingle();
    stilvorlage = data || null;
  }

  // Stil-Vorlage als zusätzliches Referenzbild (LETZTES im image[]) — nur wenn die
  // Vorlage ein Beispielbild hat und referenzbild_nutzen aktiv ist.
  if (stilvorlage?.referenzbild_nutzen && stilvorlage?.vorschau_url) {
    referenceImages.push({ url: stilvorlage.vorschau_url, name: 'stilbeispiel', isLogo: false, isStyle: true });
  }

  return { ctx: { job_id, job, kunde, motiv, mode, n, zielFormate, referenceImages, spruch, stilvorlage, logoAufKleidung, logoModus, strikt, textStil, benefits } };
}

/* Ausführer: jede fertige Variante wird SOFORT gespeichert (vorher erst nach allen
   Varianten — ein Neustart warf bezahlte Bilder weg). ergebnis.varianten_fertig zählt
   mit; bei Wiederaufnahme werden nur die fehlenden Varianten erzeugt. */
async function fuehreGenerierungAus(lauf) {
  const vor = await bereiteGenerierungVor(lauf.params || {});
  if (vor.error) throw new Error(vor.error);
  const { job_id, job, kunde, motiv, mode, n, zielFormate, referenceImages, spruch, stilvorlage, logoAufKleidung, logoModus, strikt, textStil, benefits } = vor.ctx;
  const ergebnis = { varianten_fertig: 0, creative_ids: [], ...(lauf.ergebnis || {}) };
  let fertig = lauf.fertig || 0;
  const fehler = [];
  const rest = Math.max(n - ergebnis.varianten_fertig, 0);
  const refSummary = referenceImages.map(r => r.isLogo ? 'logo' : (mode === 'foto' ? 'hintergrund' : 'person')).join('+') || 'keine';
  console.log(`[generate-bg] job ${job_id.slice(0,8)} mode=${mode} varianten=${rest}/${n} formate=${zielFormate.join('+')} refs=${refSummary} lauf=${lauf.id.slice(0,8)}`);

  const speichere = async (rows) => {
    if (!rows.length) return;
    const { data, error: insErr } = await supabase.from('talentone_creatives').insert(rows).select('id');
    if (insErr) throw new Error(`DB-Insert fehlgeschlagen: ${insErr.message}`);
    fertig += rows.length;
    ergebnis.varianten_fertig += 1;
    ergebnis.creative_ids.push(...(data || []).map(d => d.id));
    await aktualisiereLauf(lauf.id, { fertig, ergebnis, fehler });
  };

  const eineVariante = async () => {
    // Im Tool abgebrochen → keine neue Variante mehr anfangen (laufende werden noch gespeichert).
    if (await istBeendet(lauf.id)) return;
    try {
      if (mode === 'overlay') {
        const overlays = await generateOverlays({
          job, kunde, spruch,
          benefits: Array.isArray(benefits) && benefits.length ? benefits : null,
          formats: zielFormate.map(f => f === 'quadrat' ? '1:1' : f === 'feed' ? '4:5' : '9:16'),
        });
        const rows = overlays.map(o => ({
          job_id,
          format: o.format === '1:1' ? 'quadrat' : o.format === '4:5' ? 'feed' : 'story',
          typ: 'overlay', bild_url: o.bild_url, status: 'fertig',
          prompt: `Overlay · Hook: "${spruch}"`,
        }));
        if (!rows.length) throw new Error('Kein Overlay konnte gerendert werden.');
        await speichere(rows);
        return;
      }
      const v = await generateVariant({ job, kunde, motiv, mode, referenceImages, spruch, stilvorlage, logoAufKleidung, logoModus, formats: zielFormate, strikt, textStil });
      if (v.errors?.length) { console.warn(`[generate-bg] Teilfehler:`, v.errors); fehler.push(...v.errors.map(e => ({ fehler: String(e?.message || e).slice(0, 300) }))); }
      const rows = (v.ok || []).map(({ format, bildUrl, prompt, bildOhneLogoUrl, logoPosition, logoWeisseFlaeche, strikt: st, textStil: ts, renderSpec }) => ({
        job_id, format, typ: 'bild', bild_url: bildUrl,
        bild_ohne_logo_url: bildOhneLogoUrl || null,
        prompt, status: 'fertig',
        logo_position: logoPosition || null,
        logo_weisse_flaeche: logoWeisseFlaeche !== false,
        stilvorlage_id: stilvorlage?.id || null,
        ci_farben_strikt: st ? true : null,
        text_stil: ts || null,
        render_spec: renderSpec || null,
      }));
      if (rows.length) await speichere(rows);
      else await aktualisiereLauf(lauf.id, { fehler });
    } catch (err) {
      console.error(`[generate-bg] Variante:`, err.message);
      fehler.push({ fehler: String(err.message || err).slice(0, 300) });
      await aktualisiereLauf(lauf.id, { fehler });
    }
  };
  // Overlay sequenziell (Chromium), KI-Varianten parallel wie bisher.
  if (mode === 'overlay') { for (let i = 0; i < rest; i++) await eineVariante(); }
  else await Promise.all(Array.from({ length: rest }).map(eineVariante));

  if (fertig > 0) console.log(`[generate-bg] ${fertig} Creative(s) für job ${job_id} fertig.`);
  else { console.error(`[generate-bg] Alle Bilder fehlgeschlagen für job ${job_id}`); recordGenError(job_id, fehler[0]?.fehler || 'Alle Generierungsversuche fehlgeschlagen'); }
  await beendeLauf(lauf.id, { fertig, fehler, ergebnis });
}
registriereLaufTyp('creatives', lauf => (lauf.params?.konzept ? fuehreKonzeptAus(lauf) : fuehreGenerierungAus(lauf)));

/* POST /api/creatives/generate  body: { job_id, motiv, varianten?: 1-3 }
   Antwortet SOFORT mit 202 + erwarteter Bilderzahl. Die eigentliche Generierung
   läuft im Hintergrund als DB-Lauf (gpt-image-2 dauert pro Bild 30-90s, Traefik-
   Timeout ~180s) und übersteht Deploys/Neustarts. Frontend pollt /api/creatives?job_id=…
   und /api/laeufe?job_id=…. */
router.post('/generate', async (req, res) => {
  const body = req.body || {};
  const vor = await bereiteGenerierungVor(body);
  if (vor.error) return res.status(vor.status || 400).json({ error: vor.error });
  const { job_id, n, zielFormate } = vor.ctx;
  const expected = n * zielFormate.length; // jede Variante × gewählte Formate
  // Alte Fehlermeldung clearen damit das Frontend nicht den Fehler vom letzten Run sieht
  clearGenError(job_id);
  let lauf;
  try {
    lauf = await starteLauf({ job_id, typ: 'creatives', gesamt: expected, params: body, gestartet_von: req.user?.email || null });
  } catch (err) { return res.status(500).json({ error: err.message }); }
  res.status(202).json({ accepted: true, expected, lauf_id: lauf.id, message: 'Generierung gestartet — Bilder erscheinen automatisch in der Galerie.' });
  fuehreAus(lauf);
});

/* ═══════════════ Deterministische Layout-Vorlagen (A/B) ═══════════════
   Baut feste Kompositionen exakt nach (Puppeteer-Render, keine KI-Freiheit).
   Inhalte ausschließlich aus gewählten Daten. Freisteller via rembg (lokal) mit
   sauberem Fallback aufs abgedunkelte Vollbild-Layout. */

function bufferToDataUri(buffer, hintMime) {
  const b = buffer;
  let mime = hintMime || 'image/png';
  if (!hintMime && b && b.length > 12) {
    if (b[0] === 0xff && b[1] === 0xd8) mime = 'image/jpeg';
    else if (b[0] === 0x89 && b[1] === 0x50) mime = 'image/png';
    else if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) mime = 'image/webp';
  }
  return `data:${mime};base64,${Buffer.from(b).toString('base64')}`;
}

// Gemeinsame Vorbereitung für Vorschau + Render.
async function prepLayoutContext({ job_id, vorlage, foto_id, slots, freisteller }) {
  if (!istLayoutVorlage(vorlage)) { const e = new Error('Unbekannte Vorlage.'); e.status = 400; throw e; }
  if (!job_id) { const e = new Error('job_id ist Pflicht.'); e.status = 400; throw e; }
  if (!foto_id) { const e = new Error('Bitte ein Foto auswählen.'); e.status = 400; throw e; }

  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).maybeSingle();
  if (!job) { const e = new Error('Job nicht gefunden.'); e.status = 404; throw e; }
  const kunde = await ladeIdentitaet(job);
  const { data: ref } = await supabase.from('talentone_referenzbilder')
    .select('id, kunde_id, bild_url, beschreibung, kunde_freigabe').eq('id', foto_id).maybeSingle();
  if (!ref?.bild_url) { const e = new Error('Foto nicht gefunden.'); e.status = 404; throw e; }
  if (ref.kunde_freigabe === 'nein') { const e = new Error('Dieses Foto hat der Kunde gesperrt und darf nicht verwendet werden.'); e.status = 403; throw e; }

  // Foto → data-URI
  const fotoBuf = (await fetchAsBuffer(ref.bild_url)).buffer;
  const fotoUri = bufferToDataUri(fotoBuf);

  // Freisteller (nur wenn gewünscht)
  let cutoutUri = null, freisteller_ok = false, freisteller_reason = null;
  if (freisteller !== false) {
    const fr = await getOrCreateFreisteller(ref);
    if (fr.ok && fr.buffer) { cutoutUri = bufferToDataUri(fr.buffer, 'image/png'); freisteller_ok = true; }
    else { freisteller_reason = fr.reason || 'Freisteller nicht verfügbar'; }
  }

  // Transparentes Logo → data-URI (best effort)
  let logoUri = null;
  if (kunde?.logo_url) {
    try { logoUri = bufferToDataUri(await resolveTransparentLogo(kunde), 'image/png'); }
    catch (err) { console.warn('[layout] Logo nicht ladbar:', err.message); }
  }

  const defaults = buildSlotDefaults({ vorlage, job, kunde, spruch: slots?.spruch });
  const effSlots = { ...defaults, ...(slots || {}) };
  delete effSlots.spruch;

  return { job, kunde, ref, fotoUri, cutoutUri, logoUri, freisteller_ok, freisteller_reason, slots: effSlots };
}

// GET /api/creatives/layout-vorlagen → Vorlagen-Metadaten + Verfügbarkeit
// GET /api/creatives/text-stile — Typo-Presets für den Strikt-Modus.
router.get('/text-stile', (req, res) => res.json({ stile: TEXT_STILE }));

router.get('/layout-vorlagen', (req, res) => {
  res.json({ vorlagen: LAYOUT_VORLAGEN, freisteller_verfuegbar: freistellerVerfuegbar() });
});

// POST /api/creatives/layout-preview
// body: { job_id, vorlage:'A'|'B', foto_id, slots?, freisteller?:bool }
router.post('/layout-preview', async (req, res) => {
  const { job_id, vorlage, foto_id, slots, freisteller } = req.body || {};
  try {
    const ctx = await prepLayoutContext({ job_id, vorlage, foto_id, slots, freisteller });
    const [rendered, warnungen] = await Promise.all([
      renderLayoutVorlage({
        vorlage, kunde: ctx.kunde, fotoUri: ctx.fotoUri, cutoutUri: ctx.cutoutUri,
        logoUri: ctx.logoUri, slots: ctx.slots, formats: ['quadrat'], jobId: job_id,
      }),
      pruefeSlotTexteWarnung(ctx.slots, { stelle: ctx.job.stelle, region: ctx.job.region }),
    ]);
    res.json({
      preview_url: rendered[0]?.bild_url || null,
      freisteller_ok: ctx.freisteller_ok,
      freisteller_reason: ctx.freisteller_reason,
      lektorat_warnungen: warnungen,
      slots: ctx.slots,
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// POST /api/creatives/layout-render → rendert die gewählten Formate (1:1 / 4:5 / 9:16),
// legt je ein Creative an. body: { job_id, vorlage, foto_id, slots, freisteller?, formats? }
router.post('/layout-render', async (req, res) => {
  const { job_id, vorlage, foto_id, slots, freisteller, formats } = req.body || {};
  const LK = ['quadrat', 'feed', 'story'];
  const zielFormate = (Array.isArray(formats) ? [...new Set(formats.filter(f => LK.includes(f)))] : []);
  const layoutFormate = zielFormate.length ? zielFormate : ['quadrat', 'feed', 'story'];
  try {
    const ctx = await prepLayoutContext({ job_id, vorlage, foto_id, slots, freisteller });
    const rendered = await renderLayoutVorlage({
      vorlage, kunde: ctx.kunde, fotoUri: ctx.fotoUri, cutoutUri: ctx.cutoutUri,
      logoUri: ctx.logoUri, slots: ctx.slots, formats: layoutFormate, jobId: job_id,
      strikt: !!ctx.kunde?.ci_farben_strikt,
    });
    const hookText = ctx.slots.hook || ctx.slots.textblock || '';
    // render_spec: alles, um die Textebene je Format verlustfrei neu zu rendern
    // (Textblock-Positionierung). freisteller-Flag wie effektiv genutzt.
    const renderSpec = {
      kind: 'layout', vorlage, foto_id,
      freisteller: freisteller !== false,
      slots: ctx.slots,
    };
    const rows = rendered.map(r => ({
      job_id, format: r.format, typ: 'bild', bild_url: r.bild_url,
      bild_ohne_logo_url: null, status: 'fertig',
      prompt: `Layout-Vorlage ${vorlage} · Hook: "${(hookText || '').replace(/\n/g, ' ').slice(0, 120)}"`,
      render_spec: renderSpec,
    }));
    const { data: created, error: insErr } = await supabase
      .from('talentone_creatives').insert(rows).select();
    if (insErr) return res.status(500).json({ error: `DB-Insert fehlgeschlagen: ${insErr.message}` });
    res.status(201).json({ creatives: created || [] });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

/* ═══════════════ Verschiebbare Textblöcke (Layout-Vorlagen + Strikt) ═══════════════
   Rendert die Textebene eines Creatives neu — geteilt von PATCH /:id/text-positionen
   (gleiches Format, neue Positionen) und der Format-Ableitung (Zielformat,
   proportional transponierte Positionen). Quelle ist render_spec. */
async function rerenderTextLayer({ existing, job, kunde, targetFormat, overrides }) {
  const spec = existing.render_spec;
  if (!spec || !spec.kind) {
    const e = new Error('Kein render_spec — Textblöcke lassen sich für dieses Creative nicht verschieben. Bitte neu rendern.'); e.status = 409; throw e;
  }

  if (spec.kind === 'layout') {
    const ctx = await prepLayoutContext({
      job_id: existing.job_id, vorlage: spec.vorlage, foto_id: spec.foto_id,
      slots: spec.slots || {}, freisteller: spec.freisteller !== false,
    });
    const rendered = await renderLayoutVorlage({
      vorlage: spec.vorlage, kunde: ctx.kunde, fotoUri: ctx.fotoUri, cutoutUri: ctx.cutoutUri,
      logoUri: ctx.logoUri, slots: ctx.slots, formats: [targetFormat], jobId: existing.job_id,
      strikt: !!ctx.kunde?.ci_farben_strikt, overrides,
    });
    return { bildUrl: rendered[0]?.bild_url, bildOhneLogoUrl: null };
  }

  if (spec.kind === 'strikt') {
    if (!spec.base_url) { const e = new Error('Kein textfreies Basis-Motiv gespeichert.'); e.status = 409; throw e; }
    const base = (await fetchAsBuffer(spec.base_url)).buffer;
    const withText = await renderTextOverlay({
      baseBuffer: base, format: targetFormat, stil: spec.text_stil,
      hook: spec.hook, accent: spec.accent, overrides, unten: spec.unten || null,
    });
    let finalBuffer = withText, bildOhneLogoUrl = null;
    if (kunde?.logo_url) {
      try {
        const rand = Math.random().toString(36).slice(2, 8);
        bildOhneLogoUrl = await uploadBuffer({
          bucket: CREATIVES_BUCKET, path: `${existing.job_id}/raw-txt-${targetFormat}-${Date.now()}-${rand}.png`,
          buffer: withText, contentType: 'image/png',
        });
        const transparentLogo = await resolveTransparentLogo(kunde);
        finalBuffer = await composeLogoOverlay(withText, transparentLogo, existing.logo_position || {}, { weisseFlaeche: existing.logo_weisse_flaeche !== false });
      } catch (err) { console.warn('[text-layer strikt-logo]', err.message); finalBuffer = withText; }
    }
    const url = await uploadBuffer({
      bucket: CREATIVES_BUCKET, path: `${existing.job_id}/${targetFormat}-txt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`,
      buffer: finalBuffer, contentType: 'image/png',
    });
    return { bildUrl: url, bildOhneLogoUrl };
  }

  const e = new Error(`Unbekannter render_spec.kind: ${spec.kind}`); e.status = 400; throw e;
}

// Sind für ein Creative Textblöcke verschiebbar? (render_spec vorhanden)
function textBloeckeVerfuegbar(c) { return !!c?.render_spec?.kind; }

// GET /api/creatives/:id/text-bloecke → alles für den Positionier-Dialog:
// Blöcke (Key+Label, nur befüllte), aktuelle + Default-Positionen, Safe-Zone,
// Hintergrundbild (textfrei) und Slot-Texte/Akzent für den CSS-Proxy.
router.get('/:id/text-bloecke', async (req, res) => {
  const { data: c } = await supabase.from('talentone_creatives').select('*').eq('id', req.params.id).single();
  if (!c) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  const spec = c.render_spec;
  if (!spec?.kind) return res.status(409).json({ error: 'Für dieses Creative sind keine verschiebbaren Textblöcke verfügbar (kein render_spec). Bitte neu rendern.' });

  const kind = spec.kind, vorlage = spec.vorlage || null, format = c.format;
  const slots = kind === 'layout' ? (spec.slots || {}) : { hook: spec.hook };
  const hatText = (key) => {
    if (key === 'hook')      return !!String(slots.hook || spec.hook || '').trim();
    if (key === 'textblock') return !!String(slots.textblock || '').trim();
    if (key === 'stelle')    return !!String(slots.stelle || '').trim();
    if (key === 'pill')      return !!String(slots.pill || '').trim();
    return true;
  };
  const bloecke = blockDefs(kind, vorlage).filter(d => hatText(d.key)).map(d => ({ key: d.key, label: d.label }));

  const { data: job } = await supabase.from('talentone_jobs').select('kunde_id, anonym').eq('id', c.job_id).maybeSingle();
  const kunde = await ladeIdentitaet(job);
  // Exakt dieselbe CI-Logik wie die Renderer (creative-ci.js) — eine Quelle.
  const rollen = ciRollen(kunde?.farben);
  const accent = spec.accent || rollen.fill;

  let baseBildUrl = null;
  if (kind === 'strikt') baseBildUrl = spec.base_url || c.bild_ohne_logo_url || c.bild_url;
  else {
    const { data: ref } = await supabase.from('talentone_referenzbilder').select('bild_url').eq('id', spec.foto_id)
      .neq('kunde_freigabe', 'nein').maybeSingle();  // gesperrte Fotos nicht neu einrendern
    baseBildUrl = ref?.bild_url || c.bild_url;
  }

  // Dimm-Deckung am echten Basisfoto messen (Regel 1: ≤10 %, nur sehr helle Fotos) —
  // damit die Vorschau denselben leichten Dimm-Layer zeigt wie der Renderer.
  let dimAlpha = 0;
  try { if (baseBildUrl) dimAlpha = await fotoDimAlpha((await fetchAsBuffer(baseBildUrl)).buffer); } catch { dimAlpha = 0; }

  res.json({
    kind, vorlage, format,
    bloecke,
    slots,
    positionen: mergePositionen(kind, vorlage, format, c.text_positionen),
    defaults: defaultPositionen(kind, vorlage, format),
    safe: safeFrac(format),
    accent,
    base_bild_url: baseBildUrl,
    current_bild_url: c.bild_url,
    // Stil-Spec aus creative-ci.js → Vorschau rendert exakt mit den Renderer-Regeln:
    stil: {
      fill: rollen.fill,            // CI-Füllfarbe (Headline-Box, Pill-Rand B)
      ink: rollen.ink,              // kontrastsichere Textfarbe auf der Füllfarbe
      titleShadow: TITLE_SHADOW,    // dezenter Stellentitel-Schatten (kein Glow)
      dimAlpha,                     // ≤0.10 Vollflächen-Dimmung (meist 0)
      // Regel 2: oberer Verlauf (obere 35 %) — nicht beim 'balken'-Stil (trägt eigene Platte)
      scrimTop: kind === 'strikt' && spec.text_stil === 'balken' ? 0 : 0.55,
      // unterer Verlauf bei Layout und beim Info-Block unten der Sprachvarianten
      scrimBottom: kind === 'layout' || (kind === 'strikt' && spec.unten) ? 0.72 : 0,
    },
    dunkel: kind === 'layout', // (bleibt für ältere Clients; Vorschau nutzt jetzt stil)
    // Sprachvarianten (KI → Strikt-Ebene): Hook-Stil, fester Info-Block unten und
    // Gesichter-Zonen für den Gesichter-Check in der Vorschau.
    text_stil: kind === 'strikt' ? (spec.text_stil || 'clean') : null,
    unten: kind === 'strikt' ? (spec.unten || null) : null,
    gesichter: kind === 'strikt' ? (spec.gesichter || []) : [],
    sprache: c.sprache || 'de',
  });
});

/* PATCH /api/creatives/:id/text-positionen  body: { positionen: { blockKey:{x,y,scale} } }
   Rendert die Textebene mit den neuen Positionen neu (gleiches Format), ersetzt
   bild_url und speichert text_positionen. */
router.patch('/:id/text-positionen', async (req, res) => {
  const { positionen } = req.body || {};
  if (!positionen || typeof positionen !== 'object' || Array.isArray(positionen)) {
    return res.status(400).json({ error: 'positionen (Objekt) ist Pflicht.' });
  }
  for (const [k, v] of Object.entries(positionen)) {
    if (!v || typeof v !== 'object') return res.status(400).json({ error: `Block ${k}: ungültig.` });
    for (const f of ['x', 'y', 'scale']) {
      if (v[f] != null && !Number.isFinite(Number(v[f]))) return res.status(400).json({ error: `Block ${k}.${f} muss eine Zahl sein.` });
    }
  }

  const { data: existing } = await supabase.from('talentone_creatives').select('*').eq('id', req.params.id).single();
  if (!existing) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (!textBloeckeVerfuegbar(existing)) {
    return res.status(409).json({ error: 'Textblöcke für dieses Creative nicht verschiebbar (kein render_spec). Bitte neu rendern.' });
  }
  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', existing.job_id).single();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
  const kunde = await ladeIdentitaet(job);

  try {
    const oldUrl = existing.bild_url, oldRaw = existing.bild_ohne_logo_url;
    const { bildUrl, bildOhneLogoUrl } = await rerenderTextLayer({ existing, job, kunde, targetFormat: existing.format, overrides: positionen });
    const patch = { bild_url: bildUrl, text_positionen: positionen };
    if (bildOhneLogoUrl) patch.bild_ohne_logo_url = bildOhneLogoUrl;
    // Gesichter-Check (Sprachvarianten mit erkannten Gesichtern): manuelle Lage wird
    // gespeichert wie gewünscht, aber eine Überdeckung wird gemeldet.
    let warnung = null;
    const sp = existing.render_spec;
    if (sp?.kind === 'strikt' && (sp.gesichter || []).length) {
      const pos = mergePositionen('strikt', null, existing.format, positionen).hook;
      const box = schaetzeHookBox({ format: existing.format, hook: sp.hook, stil: sp.text_stil, pos });
      warnung = sp.gesichter.some(g => boxUeberlappt(box, g)) ? 'Der Hook überdeckt vermutlich ein Gesicht.' : null;
      patch.render_spec = { ...sp, hook_warnung: warnung, hook_verschoben: false };
    }
    const { data: updated, error } = await supabase.from('talentone_creatives').update(patch).eq('id', existing.id).select().single();
    if (error) return res.status(500).json({ error: error.message });
    if (oldUrl && oldUrl !== bildUrl) await deleteFromStorage(oldUrl);
    if (bildOhneLogoUrl && oldRaw && oldRaw !== bildOhneLogoUrl) await deleteFromStorage(oldRaw);
    res.json({ creative: updated, warnung });
  } catch (err) {
    console.error('[text-positionen]', err.message);
    res.status(err.status || 500).json({ error: err.message });
  }
});

/* POST /api/creatives/:id/regenerate
   body: { motiv?, mode='ki'|'foto', personenfoto_id?, foto_id? }
   Altes Creative löschen + neu im selben Format. */
router.post('/:id/regenerate', async (req, res) => {
  const { motiv, mode = 'ki', personenfoto_id, foto_id, stilvorlage_id } = req.body || {};
  if (!['ki', 'foto'].includes(mode)) return res.status(400).json({ error: 'mode muss "ki" oder "foto" sein.' });
  if (mode === 'ki' && !motiv?.trim()) return res.status(400).json({ error: 'motiv ist Pflicht in Modus "ki".' });
  if (mode === 'foto' && !foto_id) return res.status(400).json({ error: 'foto_id ist Pflicht in Modus "foto".' });

  try {
    const { data: existing, error: e1 } = await supabase
      .from('talentone_creatives').select('*').eq('id', req.params.id).single();
    if (e1 || !existing) return res.status(404).json({ error: 'Creative nicht gefunden.' });
    const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', existing.job_id).single();
    const kunde = await ladeIdentitaet(job);

    const referenceImages = [];
    if (kunde?.logo_url) referenceImages.push({ url: kunde.logo_url, name: 'logo', isLogo: true });
    const refRowId = mode === 'foto' ? foto_id : personenfoto_id;
    if (refRowId) {
      const { data: ref } = await supabase
        .from('talentone_referenzbilder').select('bild_url, beschreibung, kunde_freigabe').eq('id', refRowId).maybeSingle();
      if (ref?.kunde_freigabe === 'nein') {  // vom Kunden gesperrtes Foto nie an KI übergeben
        return res.status(403).json({ error: 'Dieses Foto hat der Kunde gesperrt und darf nicht verwendet werden.' });
      }
      if (ref?.bild_url) referenceImages.push({
        url: ref.bild_url, name: mode === 'foto' ? 'hintergrund' : 'person',
        isLogo: false, beschreibung: ref.beschreibung || null,
      });
    }
    if (mode === 'foto' && !referenceImages.some(r => !r.isLogo)) {
      return res.status(404).json({ error: 'Hintergrund-Foto nicht gefunden.' });
    }

    // Stilvorlage: explizit gewaehlt > vorherige des Creatives > NULL
    const vorlageId = stilvorlage_id !== undefined ? stilvorlage_id : existing.stilvorlage_id;
    let stilvorlage = null;
    if (vorlageId) {
      const { data } = await supabase.from('talentone_stilvorlagen')
        .select('*').eq('id', vorlageId).maybeSingle();
      stilvorlage = data || null;
    }
    // Stil-Vorlage als zusätzliches (letztes) Referenzbild, wenn aktiviert.
    if (stilvorlage?.referenzbild_nutzen && stilvorlage?.vorschau_url) {
      referenceImages.push({ url: stilvorlage.vorschau_url, name: 'stilbeispiel', isLogo: false, isStyle: true });
    }

    const { generateOneCreative } = await import('../imagegen.js');
    const result = await generateOneCreative({
      job, kunde, motiv, mode, format: existing.format, referenceImages, stilvorlage,
    });

    // Erst neues Creative anlegen, dann altes löschen (Storage + DB)
    const { data: created, error: insErr } = await supabase
      .from('talentone_creatives')
      .insert({
        job_id: existing.job_id,
        format: existing.format,
        typ: 'bild',
        bild_url: result.bildUrl,
        bild_ohne_logo_url: result.bildOhneLogoUrl || null,
        prompt: result.prompt,
        status: 'fertig',
        stilvorlage_id: stilvorlage?.id || null,
      })
      .select()
      .single();
    if (insErr) return res.status(500).json({ error: insErr.message });

    await deleteFromStorage(existing.bild_url);
    if (existing.bild_ohne_logo_url) await deleteFromStorage(existing.bild_ohne_logo_url);
    await supabase.from('talentone_creatives').delete().eq('id', existing.id);

    res.status(201).json({ creative: created });
  } catch (err) {
    console.error('[regenerate]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* POST /api/creatives/:id/archivieren — archiviert=true.
   Standard-Weg zum „Entfernen" aus der Galerie. Bild bleibt in Storage + DB. */
router.post('/:id/archivieren', async (req, res) => {
  const { data, error } = await supabase.from('talentone_creatives')
    .update({ archiviert: true }).eq('id', req.params.id).select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ creative: data });
});

/* POST /api/creatives/:id/wiederherstellen — archiviert=false.
   Aus der Archiv-Ansicht zurück in die aktive Galerie. */
router.post('/:id/wiederherstellen', async (req, res) => {
  const { data, error } = await supabase.from('talentone_creatives')
    .update({ archiviert: false }).eq('id', req.params.id).select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ creative: data });
});

/* DELETE /api/creatives/:id — Endgültig löschen (Storage + DB-Zeile).
   Nur zulässig für BEREITS ARCHIVIERTE Creatives, damit ein versehentliches
   Verwerfen aktiver Bilder nicht möglich ist. */
router.delete('/:id', async (req, res) => {
  const { data: existing } = await supabase
    .from('talentone_creatives')
    .select('bild_url, bild_ohne_logo_url, archiviert')
    .eq('id', req.params.id)
    .maybeSingle();
  if (!existing) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (existing.archiviert !== true) {
    return res.status(409).json({
      error: 'Endgültiges Löschen nur für archivierte Creatives. Bitte zuerst archivieren.',
    });
  }
  if (existing.bild_url) await deleteFromStorage(existing.bild_url);
  if (existing.bild_ohne_logo_url) await deleteFromStorage(existing.bild_ohne_logo_url);
  const { error } = await supabase.from('talentone_creatives').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

/* POST /api/creatives/:id/reel — Kling AI Video aus Story-Bild.
   Antwortet sofort 202, generiert im Hintergrund (1-3 Min). Fertiges Video erscheint
   als neuer Creative-Eintrag mit typ=video, parent_id=<originalBildId>. */
router.post('/:id/reel', async (req, res) => {
  if (!process.env.KLING_ACCESS_KEY || !process.env.KLING_SECRET_KEY) {
    return res.status(501).json({ error: 'Kling-Keys nicht konfiguriert.' });
  }

  const { data: existing, error } = await supabase
    .from('talentone_creatives').select('*').eq('id', req.params.id).single();
  if (error || !existing) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (existing.format !== 'story') return res.status(400).json({ error: 'Reel nur für 9:16-Creatives möglich.' });
  if (existing.typ === 'video') return res.status(400).json({ error: 'Quelle muss ein Bild sein, kein Video.' });
  if (!existing.bild_url) return res.status(400).json({ error: 'Keine Bild-URL am Creative.' });

  res.status(202).json({
    accepted: true,
    message: 'Reel-Generierung gestartet — kann 1-3 Minuten dauern. Das Video erscheint automatisch in der Galerie.',
  });

  (async () => {
    try {
      const { generateReelFromImage } = await import('../kling.js');
      const { url } = await generateReelFromImage({
        imageUrl: existing.bild_url,
        prompt: 'Subtle cinematic motion, gentle camera movement, keep all text and overlay elements perfectly stable and sharp',
        jobId: existing.job_id,
      });

      const { error: insErr } = await supabase.from('talentone_creatives').insert({
        job_id: existing.job_id,
        format: 'story',
        typ: 'video',
        bild_url: url,
        prompt: `Kling Reel aus Creative ${existing.id}`,
        status: 'fertig',
        parent_id: existing.id,
      });
      if (insErr) console.error('[reel-bg] DB-Insert:', insErr.message);
      else console.log(`[reel-bg] Reel fertig für creative ${existing.id.slice(0, 8)}`);
    } catch (err) {
      console.error('[reel-bg]', err.message);
    }
  })().catch(err => console.error('[reel-bg] uncaught:', err));
});

/* POST /api/creatives/animieren — „Animierte Variante": Referenzfoto → Higgsfield-
   Video (nur Ambient-Bewegung) + Text-Overlay (Layout A/B). Legt sofort eine
   processing-Zeile an (typ=video, quelle=higgsfield_video), füllt sie im Hintergrund.
   body: { job_id, foto_id, format:'quadrat'|'feed'|'story', vorlage:'A'|'B', spruch? } */
router.post('/animieren', async (req, res) => {
  if (!higgsfieldKonfiguriert()) return res.status(501).json({ error: 'Higgsfield-Key (HIGGSFIELD_API_KEY) nicht konfiguriert.' });
  const { job_id, foto_id, format = 'story', vorlage = 'A', spruch } = req.body || {};
  const LK = ['quadrat', 'feed', 'story'];
  if (!LK.includes(format)) return res.status(400).json({ error: 'Ungültiges Format.' });
  if (!istLayoutVorlage(vorlage)) return res.status(400).json({ error: 'Ungültige Vorlage.' });

  try {
    // KI-Freigabe des Fotos prüfen (zusätzlich zur kunde_freigabe-Prüfung in prepLayoutContext).
    const { data: refCheck } = await supabase.from('talentone_referenzbilder')
      .select('ki_verarbeitung_erlaubt, kunde_freigabe').eq('id', foto_id).maybeSingle();
    if (!refCheck) return res.status(404).json({ error: 'Foto nicht gefunden.' });
    if (refCheck.kunde_freigabe === 'nein') return res.status(403).json({ error: 'Dieses Foto hat der Kunde gesperrt.' });
    if (refCheck.ki_verarbeitung_erlaubt === false) return res.status(403).json({ error: 'Für dieses Foto ist die KI-Verarbeitung nicht erlaubt.' });

    const ctx = await prepLayoutContext({ job_id, vorlage, foto_id, slots: spruch ? { spruch } : null, freisteller: false });
    if (ctx.kunde?.keine_ki_bilder) return res.status(403).json({ error: 'Für diesen Kunden sind KI-Bilder deaktiviert.' });

    const renderSpec = { kind: 'higgsfield_video', vorlage, foto_id, format, slots: ctx.slots };
    const { data: created, error: insErr } = await supabase.from('talentone_creatives').insert({
      job_id, format, typ: 'video', quelle: 'higgsfield_video', referenzbild_id: foto_id,
      bild_url: null, status: 'processing',
      prompt: `Animierte Variante (Vorlage ${vorlage}, ${format})`,
      render_spec: renderSpec,
    }).select().single();
    if (insErr) return res.status(500).json({ error: `DB-Insert fehlgeschlagen: ${insErr.message}` });

    res.status(202).json({ creative: created, message: 'Animation gestartet — das Video erscheint in 1-3 Minuten in der Galerie.' });

    (async () => {
      await erzeugeAnimiertesCreative({
        creativeId: created.id, job: ctx.job, kunde: ctx.kunde, refBildUrl: ctx.ref.bild_url,
        logoUri: ctx.logoUri, vorlage, format, slots: ctx.slots,
      });
    })().catch(err => console.error('[animate-bg] uncaught:', err));
  } catch (err) {
    if (res.headersSent) return;
    res.status(err.status || 500).json({ error: err.message });
  }
});

/* POST /api/creatives/:id/animieren-retry — erneut versuchen. Ist das Higgsfield-
   Rohvideo schon da (nur Overlay/ffmpeg hat gehakt), wird NUR das Overlay neu gebaut
   (keine neuen Credits); sonst läuft die volle Pipeline erneut. */
router.post('/:id/animieren-retry', async (req, res) => {
  if (!higgsfieldKonfiguriert()) return res.status(501).json({ error: 'Higgsfield-Key nicht konfiguriert.' });
  const { data: existing } = await supabase.from('talentone_creatives').select('*').eq('id', req.params.id).single();
  if (!existing) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (existing.quelle !== 'higgsfield_video') return res.status(400).json({ error: 'Kein animiertes Creative.' });

  const spec = existing.render_spec || {};
  const vorlage = spec.vorlage || 'A';
  const format = spec.format || existing.format || 'story';
  try {
    const ctx = await prepLayoutContext({ job_id: existing.job_id, vorlage, foto_id: spec.foto_id || existing.referenzbild_id, slots: null, freisteller: false });
    await supabase.from('talentone_creatives').update({ status: 'processing', fehler: null }).eq('id', existing.id);
    res.status(202).json({ accepted: true, message: 'Erneuter Versuch gestartet.' });

    (async () => {
      await erzeugeAnimiertesCreative({
        creativeId: existing.id, job: ctx.job, kunde: ctx.kunde, refBildUrl: ctx.ref.bild_url,
        logoUri: ctx.logoUri, vorlage, format, slots: spec.slots || ctx.slots,
        rohVideoUrl: existing.roh_video_url || null,
      });
    })().catch(err => console.error('[animate-retry-bg] uncaught:', err));
  } catch (err) {
    if (res.headersSent) return;
    res.status(err.status || 500).json({ error: err.message });
  }
});

/* ─────────────── Story (9:16) aus Feed-Creative ableiten ───────────────
   Hintergrund-Job (wie /reel): Outpainting via gpt-image-2, dann neue Zeile mit
   format='story', parent_id=Ursprungs-Creative. Fehler → in-memory Fehlerstatus
   (getGenError) fürs Frontend; es entsteht NIE eine Zeile ohne Bild-URL. */
async function deriveStoryInBackground(existing, job, kunde, targetFormat = 'story') {
  try {
    // Layout-/Strikt-Creatives (render_spec vorhanden): deterministisch im
    // Zielformat NEU rendern (exakt, kein KI-Outpainting) und die Textblock-
    // Positionen proportional übernehmen. Genau das verlangt die Verifikation.
    if (textBloeckeVerfuegbar(existing)) {
      const overrides = transponierePositionen(existing.text_positionen, existing.format, targetFormat);
      const { bildUrl, bildOhneLogoUrl } = await rerenderTextLayer({ existing, job, kunde, targetFormat, overrides });
      const { error: insErr } = await supabase.from('talentone_creatives').insert({
        job_id: existing.job_id, format: targetFormat, typ: 'bild',
        bild_url: bildUrl, bild_ohne_logo_url: bildOhneLogoUrl || null,
        logo_position: existing.logo_position || null,
        logo_weisse_flaeche: existing.logo_weisse_flaeche !== false,
        prompt: existing.prompt, status: 'fertig', parent_id: existing.id,
        stilvorlage_id: existing.stilvorlage_id || null,
        render_spec: existing.render_spec,
        text_positionen: overrides || null,
      });
      if (insErr) { console.error(`[${targetFormat}-derive-spec] DB-Insert:`, insErr.message); recordGenError(existing.job_id, new Error(insErr.message)); }
      else console.log(`[${targetFormat}-derive-spec] ${targetFormat} (deterministisch) fertig für creative ${existing.id.slice(0, 8)}`);
      return;
    }

    let stilPrompt = '';
    if (existing.stilvorlage_id) {
      const { data: sv } = await supabase.from('talentone_stilvorlagen')
        .select('layout_prompt').eq('id', existing.stilvorlage_id).maybeSingle();
      stilPrompt = sv?.layout_prompt || '';
    }
    const { bildUrl, bildOhneLogoUrl, prompt, logoPosition, logoWeisseFlaeche } =
      await deriveStoryFromFeed({ job, kunde, creative: existing, stilPrompt, targetFormat });

    const { error: insErr } = await supabase.from('talentone_creatives').insert({
      job_id: existing.job_id,
      format: targetFormat,
      typ: existing.typ === 'overlay' ? 'overlay' : 'bild', // typ analog zum Parent
      bild_url: bildUrl,
      bild_ohne_logo_url: bildOhneLogoUrl || null,
      logo_position: logoPosition || null,
      logo_weisse_flaeche: logoWeisseFlaeche !== false, // Ableitung erbt die Wahl des Feed-Originals
      prompt,
      status: 'fertig',
      parent_id: existing.id,
      stilvorlage_id: existing.stilvorlage_id || null,
    });
    if (insErr) { console.error(`[${targetFormat}-derive-bg] DB-Insert:`, insErr.message); recordGenError(existing.job_id, new Error(insErr.message)); }
    else console.log(`[${targetFormat}-derive-bg] ${targetFormat} fertig für creative ${existing.id.slice(0, 8)}`);
  } catch (err) {
    console.error('[derive-bg]', err.message);
    recordGenError(existing.job_id, err);
  }
}

/* POST /api/creatives/:id/story-ableiten — eine Feed-Zeile → 9:16-Story. */
router.post('/:id/story-ableiten', async (req, res) => {
  const { data: existing, error } = await supabase
    .from('talentone_creatives').select('*').eq('id', req.params.id).single();
  if (error || !existing) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  // Deterministische Layout-/Strikt-Ableitung braucht kein OpenAI; nur der
  // KI-Outpainting-Pfad benötigt den Key.
  if (!textBloeckeVerfuegbar(existing) && !process.env.OPENAI_API_KEY) {
    return res.status(501).json({ error: 'OPENAI_API_KEY nicht konfiguriert.' });
  }
  if (existing.format !== 'quadrat') return res.status(400).json({ error: 'Story-Ableitung nur aus Feed-Creatives (1:1) möglich.' });
  if (existing.typ === 'video') return res.status(400).json({ error: 'Quelle muss ein Bild sein, kein Video.' });
  if (!existing.bild_url && !existing.bild_ohne_logo_url) return res.status(400).json({ error: 'Keine Bild-URL am Creative.' });

  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', existing.job_id).single();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
  const kunde = await ladeIdentitaet(job);

  clearGenError(existing.job_id);
  res.status(202).json({ accepted: true, parent_id: existing.id, message: 'Story-Ableitung gestartet — die 9:16-Version erscheint automatisch in der Galerie.' });

  deriveStoryInBackground(existing, job, kunde)
    .catch(err => console.error('[story-derive] uncaught:', err));
});

/* POST /api/creatives/story-ableiten-alle  body: { job_id }
   Leitet aus allen Feed-Creatives (1:1, kein Video) Stories ab — überspringt
   Feed-Creatives, die bereits eine (nicht archivierte) Story-Ableitung haben. */
router.post('/story-ableiten-alle', async (req, res) => {
  if (!process.env.OPENAI_API_KEY) return res.status(501).json({ error: 'OPENAI_API_KEY nicht konfiguriert.' });
  const { job_id } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });

  const { data: creatives, error } = await supabase
    .from('talentone_creatives').select('*').eq('job_id', job_id).neq('archiviert', true);
  if (error) return res.status(500).json({ error: error.message });

  const list = creatives || [];
  const feed = list.filter(c => c.format === 'quadrat' && c.typ !== 'video');
  const hatStory = new Set(list.filter(c => c.format === 'story' && c.parent_id).map(c => c.parent_id));
  const todo = feed.filter(c => !hatStory.has(c.id));

  if (!todo.length) {
    return res.status(200).json({ accepted: true, started: 0, message: 'Keine offenen Feed-Creatives — alle haben bereits eine Story-Ableitung.' });
  }

  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).single();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
  const kunde = await ladeIdentitaet(job);

  clearGenError(job_id);
  res.status(202).json({ accepted: true, started: todo.length, message: `${todo.length} Story-Ableitung(en) gestartet.` });

  // Sequentiell — schont OpenAI-Rate-Limits (jede Ableitung ist ein gpt-image-Call).
  (async () => { for (const c of todo) await deriveStoryInBackground(c, job, kunde); })()
    .catch(err => console.error('[story-derive-alle] uncaught:', err));
});

/* POST /api/creatives/:id/feed-ableiten — eine 1:1-Zeile → 4:5-Feed (Mobile-Feed). */
router.post('/:id/feed-ableiten', async (req, res) => {
  const { data: existing, error } = await supabase
    .from('talentone_creatives').select('*').eq('id', req.params.id).single();
  if (error || !existing) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (!textBloeckeVerfuegbar(existing) && !process.env.OPENAI_API_KEY) {
    return res.status(501).json({ error: 'OPENAI_API_KEY nicht konfiguriert.' });
  }
  if (existing.format !== 'quadrat') return res.status(400).json({ error: '4:5-Ableitung nur aus 1:1-Creatives möglich.' });
  if (existing.typ === 'video') return res.status(400).json({ error: 'Quelle muss ein Bild sein, kein Video.' });
  if (!existing.bild_url && !existing.bild_ohne_logo_url) return res.status(400).json({ error: 'Keine Bild-URL am Creative.' });

  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', existing.job_id).single();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
  const kunde = await ladeIdentitaet(job);

  clearGenError(existing.job_id);
  res.status(202).json({ accepted: true, parent_id: existing.id, message: '4:5-Ableitung gestartet — die Feed-Version erscheint automatisch in der Galerie.' });

  deriveStoryInBackground(existing, job, kunde, 'feed')
    .catch(err => console.error('[feed-derive] uncaught:', err));
});

/* PATCH /api/creatives/:id/adcopy  body: { adcopy_id: uuid|null }
   Ordnet dem Creative höchstens EINE Ad-Copy zu (null = allgemein/keine). Die Copy muss
   zum selben Job gehören. Rein relationale Zuordnung — kein Bild-Rerender, keine Meta-
   Wirkung (Meta ist read-only). */
router.patch('/:id/adcopy', async (req, res) => {
  const { adcopy_id } = req.body || {};
  const { data: creative, error: cErr } = await supabase
    .from('talentone_creatives').select('id, job_id').eq('id', req.params.id).single();
  if (cErr || !creative) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (adcopy_id) {
    const { data: copy } = await supabase
      .from('talentone_adcopies').select('id, job_id').eq('id', adcopy_id).maybeSingle();
    if (!copy) return res.status(404).json({ error: 'Ad-Copy nicht gefunden.' });
    if (copy.job_id !== creative.job_id) return res.status(400).json({ error: 'Ad-Copy gehört zu einem anderen Job.' });
  }
  const { data, error } = await supabase.from('talentone_creatives')
    .update({ adcopy_id: adcopy_id || null }).eq('id', req.params.id).select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ creative: data });
});

/* PATCH /api/creatives/:id/logo-position
   body: { x?, y?, width_pct? }  — Werte 0..1, x/y = Zentrum des Logos.
   Rendert das Creative aus bild_ohne_logo_url + kunden.logo_transparent_url
   neu; ersetzt bild_url + speichert logo_position. */
router.patch('/:id/logo-position', async (req, res) => {
  const { x, y, width_pct, weisse_flaeche } = req.body || {};
  const position = {};
  if (x != null) position.x = Number(x);
  if (y != null) position.y = Number(y);
  if (width_pct != null) position.width_pct = Number(width_pct);
  for (const k of Object.keys(position)) {
    if (!Number.isFinite(position[k]) || position[k] < 0 || position[k] > 1) {
      return res.status(400).json({ error: `${k} muss Zahl zwischen 0 und 1 sein.` });
    }
  }

  const { data: existing, error: e1 } = await supabase
    .from('talentone_creatives').select('*').eq('id', req.params.id).single();
  if (e1 || !existing) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (!existing.bild_ohne_logo_url) {
    return res.status(409).json({ error: 'Kein Roh-Bild (bild_ohne_logo_url) gespeichert — Logo-Position lässt sich für dieses Creative nicht nachjustieren. Bitte neu generieren.' });
  }

  const { data: job } = await supabase.from('talentone_jobs').select('kunde_id, anonym').eq('id', existing.job_id).single();
  const kunde = await ladeIdentitaet(job);
  if (!kunde?.logo_url) return res.status(400).json({ error: 'Kunde hat kein Logo hinterlegt.' });

  // Effektive Flächen-Wahl: expliziter Toggle > bisheriger Creative-Wert. „Ohne Fläche"
  // verlangt ein hinterlegtes transparentes Logo — NICHT on-the-fly herausrechnen.
  const flaeche = weisse_flaeche !== undefined ? !!weisse_flaeche : (existing.logo_weisse_flaeche !== false);
  if (!flaeche && !kunde.logo_transparent_url) {
    return res.status(400).json({ error: 'Transparentes Logo fehlt in der Kundenakte — „ohne weiße Fläche" nicht möglich.' });
  }

  try {
    const transparentLogo = await resolveTransparentLogo(kunde);
    const base = await fetchAsBuffer(existing.bild_ohne_logo_url);
    const composed = await composeLogoOverlay(base.buffer, transparentLogo, position, { weisseFlaeche: flaeche });

    // Neues Bild uploaden, altes ersetzen
    const path = `${existing.job_id}/${existing.format}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
    const newUrl = await uploadBuffer({
      bucket: CREATIVES_BUCKET, path, buffer: composed, contentType: 'image/png',
    });
    const oldUrl = existing.bild_url;

    const { data: updated, error: uErr } = await supabase.from('talentone_creatives')
      .update({ bild_url: newUrl, logo_position: position, logo_weisse_flaeche: flaeche })
      .eq('id', existing.id).select().single();
    if (uErr) return res.status(500).json({ error: uErr.message });

    if (oldUrl && oldUrl !== existing.bild_ohne_logo_url) await deleteFromStorage(oldUrl);

    res.json({ creative: updated });
  } catch (err) {
    console.error('[logo-position]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* GET /api/creatives/logo-refresh-info?job_id=…
   Liefert alles fuer Banner + Auswahl-Modal des Logo-Tauschs:
   - logo_url / logo_uploaded_at des Kunden
   - offene_review (Transparenz-Hinweis)
   - je aktivem Creative: veraltet? (aelter als Logo), tauschbar? + Grund */
router.get('/logo-refresh-info', async (req, res) => {
  const { job_id } = req.query;
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });

  const { data: job } = await supabase.from('talentone_jobs').select('id, kunde_id, anonym').eq('id', job_id).single();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
  const kunde = await ladeIdentitaet(job);

  const { data: creatives = [] } = await supabase.from('talentone_creatives')
    .select('id, format, typ, created_at, bild_url, bild_ohne_logo_url, logo_position')
    .eq('job_id', job_id).eq('archiviert', false)
    .order('created_at', { ascending: false });

  const logoTs = kunde?.logo_uploaded_at ? new Date(kunde.logo_uploaded_at).getTime() : null;

  const rows = creatives.map(c => {
    let swappable = false, reason = null;
    if (c.typ === 'video') { reason = 'Video — Logo-Tausch nicht möglich.'; }
    else if (c.typ === 'overlay') { swappable = true; }
    else if (c.bild_ohne_logo_url) { swappable = true; }
    else { reason = 'Kein Basisbild gespeichert — nur Neu-Generierung möglich.'; }
    // "veraltet" = vor dem letzten Logo-Upload entstanden
    const veraltet = logoTs != null && new Date(c.created_at).getTime() < logoTs;
    return {
      id: c.id, format: c.format, typ: c.typ, created_at: c.created_at,
      bild_url: c.bild_url, hat_position: !!c.logo_position,
      veraltet, swappable, reason,
    };
  });

  // Offene Review-Runde? (Kunde hat Entwuerfe zur Freigabe -> Transparenz-Hinweis)
  const { data: latestReview } = await supabase.from('talentone_reviews')
    .select('status, runde').eq('job_id', job_id)
    .order('runde', { ascending: false }).limit(1).maybeSingle();

  res.json({
    logo_url: kunde?.logo_url || null,
    logo_uploaded_at: kunde?.logo_uploaded_at || null,
    hat_logo: !!kunde?.logo_url,
    offene_review: latestReview?.status === 'offen',
    review_runde: latestReview?.runde || null,
    creatives: rows,
  });
});

/* POST /api/creatives/logo-refresh  body: { job_id, creative_ids: [] }
   Rendert die gewaehlten Creatives mit dem AKTUELLEN Logo neu (in-place),
   ohne die KI-Bilder neu zu generieren. Nicht-tauschbare (Video / kein
   Basisbild) werden mit Grund uebersprungen, nicht abgebrochen. */
router.post('/logo-refresh', async (req, res) => {
  const { job_id, creative_ids } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  if (!Array.isArray(creative_ids) || creative_ids.length === 0) {
    return res.status(400).json({ error: 'creative_ids (nicht leer) ist Pflicht.' });
  }

  const { data: job } = await supabase.from('talentone_jobs').select('id, kunde_id, anonym').eq('id', job_id).single();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
  const kunde = await ladeIdentitaet(job);
  if (!kunde?.logo_url) return res.status(400).json({ error: 'Kunde hat kein Logo hinterlegt.' });

  const { data: creatives = [] } = await supabase.from('talentone_creatives')
    .select('*').eq('job_id', job_id).eq('archiviert', false).in('id', creative_ids);

  // Transparentes Logo einmal aufloesen — gilt fuer alle Bild-Creatives.
  let transparentLogo = null;
  try { transparentLogo = await resolveTransparentLogo(kunde); }
  catch (err) { return res.status(500).json({ error: `Logo konnte nicht aufbereitet werden: ${err.message}` }); }

  const ergebnisse = [];
  for (const c of creatives) {
    try {
      if (c.typ === 'video') { ergebnisse.push({ id: c.id, ok: false, reason: 'Video — übersprungen.' }); continue; }
      if (c.typ === 'overlay') {
        const updated = await relogoOverlayCreative(c, job, kunde);
        ergebnisse.push({ id: c.id, ok: true, bild_url: updated.bild_url }); continue;
      }
      if (!c.bild_ohne_logo_url) {
        ergebnisse.push({ id: c.id, ok: false, reason: 'Kein Basisbild — nur Neu-Generierung möglich.' }); continue;
      }
      const updated = await relogoBildCreative(c, transparentLogo);
      ergebnisse.push({ id: c.id, ok: true, bild_url: updated.bild_url });
    } catch (err) {
      console.error(`[logo-refresh] Creative ${c.id}:`, err.message);
      ergebnisse.push({ id: c.id, ok: false, reason: err.message });
    }
  }

  const erfolge = ergebnisse.filter(r => r.ok).length;
  console.log(`[logo-refresh] job ${job_id.slice(0,8)}: ${erfolge}/${ergebnisse.length} Creatives neu belogo-t.`);
  res.json({ aktualisiert: erfolge, gesamt: ergebnisse.length, ergebnisse });
});

/* POST /api/creatives/:id/edit-preview  body: { wunsch }
   Gezielte Änderung: erhält das bestehende Creative und ändert nur den Wunsch.
   Erzeugt eine VORSCHAU (Storage-Upload), legt noch keine DB-Row an — das macht
   edit-apply nach dem Vorher/Nachher-Vergleich. Overlay-Creatives werden
   deterministisch neu gerendert (perfektes Text-Ergebnis). */
router.post('/:id/edit-preview', async (req, res) => {
  const wunsch = (req.body?.wunsch || '').trim();
  if (!wunsch) return res.status(400).json({ error: 'Änderungswunsch (wunsch) ist Pflicht.' });
  const logoAufKleidung = req.body?.logo_auf_kleidung === true || willLogoImMotiv(wunsch);
  const logoModus = req.body?.logo_kleidung_modus === 'icon' ? 'icon' : 'voll';

  const { data: existing, error: e1 } = await supabase
    .from('talentone_creatives').select('*').eq('id', req.params.id).single();
  if (e1 || !existing) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (existing.typ === 'video') return res.status(400).json({ error: 'Videos können nicht gezielt geändert werden.' });

  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', existing.job_id).single();
  const kunde = await ladeIdentitaet(job);

  try {
    // Overlay (Modus C): deterministisch neu rendern — pixelperfekter Text.
    if (existing.typ === 'overlay') {
      const aktHook = (existing.prompt || '').match(/Hook:\s*"([^"]*)"/)?.[1] || '';
      const neuHook = await neuerHookAusWunsch({ hook: aktHook, wunsch });
      const fmt = existing.format === 'story' ? '9:16' : existing.format === 'feed' ? '4:5' : '1:1';
      const overlays = await generateOverlays({ job, kunde, spruch: neuHook, benefits: null, formats: [fmt] });
      const match = overlays.find(o => o.format === fmt) || overlays[0];
      if (!match?.bild_url) throw new Error('Overlay-Render lieferte kein Bild.');
      return res.json({ preview: { bild_url: match.bild_url, bild_ohne_logo_url: null, typ: 'overlay' }, deterministisch: true });
    }

    // Bild (ki/foto): gpt-image-2 /images/edits auf dem Basisbild.
    const { bildUrl, bildOhneLogoUrl } = await generateGezielteAenderung({ job, kunde, creative: existing, wunsch, logoAufKleidung, logoModus });
    res.json({ preview: { bild_url: bildUrl, bild_ohne_logo_url: bildOhneLogoUrl, typ: 'bild' }, deterministisch: false });
  } catch (err) {
    console.error('[edit-preview]', err.message);
    res.status(500).json({ error: friendlyOpenAIError(err) });
  }
});

/* POST /api/creatives/edit-discard  body: { urls: [] }
   Loescht verworfene Vorschau-Dateien aus dem Storage (bei "Neu versuchen" /
   Abbrechen), damit nur der final uebernommene Stand liegen bleibt. Best-effort. */
router.post('/edit-discard', async (req, res) => {
  const urls = Array.isArray(req.body?.urls) ? req.body.urls.filter(Boolean) : [];
  await Promise.all(urls.map(u => deleteFromStorage(u).catch(() => {})));
  res.json({ ok: true, geloescht: urls.length });
});

/* POST /api/creatives/:id/edit-apply  body: { wunsch, bild_url, bild_ohne_logo_url }
   Uebernimmt die Vorschau als NEUE Version neben dem Original (parent_id-Link,
   Original bleibt). Erbt Format, typ, stilvorlage_id und Logo-Position. */
router.post('/:id/edit-apply', async (req, res) => {
  const { wunsch, bild_url, bild_ohne_logo_url } = req.body || {};
  if (!bild_url) return res.status(400).json({ error: 'bild_url (Vorschau) ist Pflicht.' });

  const { data: original, error: e1 } = await supabase
    .from('talentone_creatives').select('*').eq('id', req.params.id).single();
  if (e1 || !original) return res.status(404).json({ error: 'Original-Creative nicht gefunden.' });

  const { data: created, error: insErr } = await supabase
    .from('talentone_creatives')
    .insert({
      job_id: original.job_id,
      format: original.format,
      typ: original.typ,
      bild_url,
      bild_ohne_logo_url: bild_ohne_logo_url || null,
      logo_position: original.logo_position || null,
      logo_weisse_flaeche: original.logo_weisse_flaeche !== false,
      stilvorlage_id: original.stilvorlage_id || null,
      parent_id: original.id,
      status: 'fertig',
      prompt: `${original.prompt || ''}${original.prompt ? ' · ' : ''}Gezielt geändert: ${(wunsch || '').slice(0, 200)}`,
    })
    .select().single();
  if (insErr) return res.status(500).json({ error: insErr.message });

  console.log(`[edit-apply] job ${original.job_id.slice(0,8)}: gezielte Änderung als neue Version ${created.id.slice(0,8)}.`);
  res.status(201).json({ creative: created });
});

/* ═══════════════ Sprachvariante (PL, erweiterbar) ═══════════════
   „Übersetzen nach …" erzeugt zu jedem aktiven DE-Creative einer Stelle eine
   eigene Zeile mit sprache='pl' + original_id. Das Original bleibt unverändert.
   - Strikt/Layout (render_spec): gleiches Basisbild, gleiche Positionen, nur die
     Slot-Texte übersetzt → Textebene neu gerendert.
   - KI/Upload (Text ins Bild gemalt): Texte per Vision lesen + übersetzen, Bild-Edit
     entfernt alle Schriftzüge aus bild_ohne_logo_url, dann PL-Text als Strikt-Ebene
     (Hook oben + Info-Block unten) + Logo. Ergebnis hat render_spec → editierbar.
   Alles bleibt Entwurf (kein Upload zu Meta o. ä.). */


function sprachKontext(job, kunde) {
  return { firmenname: kunde?.firmenname || '', stelle: job?.stelle || '', region: job?.region || '' };
}

const LAYOUT_UEBERSETZ_SLOTS = ['hook', 'stelle', 'pill', 'textblock'];

async function uploadCreativePng(buffer, path) {
  return uploadBuffer({ bucket: CREATIVES_BUCKET, path, buffer, contentType: 'image/png' });
}

// KI-/Upload-Creative: Basis ohne Text (Bild-Edit) + PL-Strikt-Ebene + Logo.
// Neuestes textfreies Basisbild zu diesem Original (Dateiname trägt die Original-ID).
async function vorhandeneSprachBasis(original) {
  try {
    const prefix = `sprach-base-${original.id.slice(0, 8)}-entfernen-${original.format}-`;
    const { data } = await supabase.storage.from('talentone-creatives')
      .list(original.job_id, { search: prefix, limit: 20, sortBy: { column: 'created_at', order: 'desc' } });
    const f = (data || []).find(o => o.name.startsWith(prefix));
    return f ? `${process.env.SUPABASE_URL}/storage/v1/object/public/talentone-creatives/${original.job_id}/${f.name}` : null;
  } catch { return null; }
}

// lage = { deBox?, gesichter?, start? } — Hook-Box des DE-Originals, Gesichter-Boxen,
// oder (bei Bearbeitung) die aktuelle Position als Startpunkt.
async function renderKiSprachvariante({ original, job, kunde, texte, methode, baseUrl: vorhandeneBase, lage = {} }) {
  const rand = () => Math.random().toString(36).slice(2, 8);
  const quelleUrl = original.bild_ohne_logo_url || original.bild_url;
  let baseUrl = vorhandeneBase;
  // Ein bereits bezahltes textfreies Basisbild (z. B. aus einem Lauf, der erst beim
  // Text-Render scheiterte) wiederverwenden statt neu zu erzeugen. Nur für 'entfernen';
  // 'neu' ist ausdrücklich der Wunsch nach einer frischen Szene.
  if (!baseUrl && methode !== 'neu') baseUrl = await vorhandeneSprachBasis(original);
  if (!baseUrl) {
    const base = await entferneTexteAusBild({ bildUrl: quelleUrl, format: original.format, methode });
    baseUrl = await uploadCreativePng(base, `${original.job_id}/sprach-base-${original.id.slice(0, 8)}-${methode}-${original.format}-${Date.now()}-${rand()}.png`);
  }
  const accent = pickFillColor(kunde?.farben);
  const spec = {
    // 'balken': Hook auf eigener CI-Platte — lesbar auf jedem Foto und dem Pinsel-Banner
    // des KI-Originals am nächsten ('clean' = CI-Farbe direkt aufs Foto war bei dunklen
    // CI-Farben kaum lesbar, Verprobung 30.11.).
    kind: 'strikt', base_url: baseUrl, hook: texte.hook || '', text_stil: 'balken', accent,
    unten: { stelle: texte.stelle || '', pill: texte.pill || '', punkte: texte.punkte || [] },
    quelle: 'ki-text-entfernt', methode,
  };
  // Hook an die Stelle des deutschen Hooks (gleiche Box je Format) + Gesichter-Check.
  // Gesichter auf dem textfreien Basisbild (= worauf die PL-Ebene liegt), außer bekannt.
  const gesichter = Array.isArray(lage.gesichter) ? lage.gesichter : await findeGesichter({ bildUrl: baseUrl });
  const platz = platziereHook({
    format: original.format, hook: spec.hook, stil: spec.text_stil, unten: spec.unten,
    deBox: lage.deBox || null, start: lage.start || null, gesichter,
  });
  Object.assign(spec, { de_hook_box: lage.deBox || null, gesichter, hook_verschoben: platz.verschoben, hook_warnung: platz.warnung });
  const positionen = { hook: platz.pos };
  // Logo nur overlayen, wenn die Quelle logofrei war (sonst steckt es schon im Bild).
  const mitLogo = !!(kunde?.logo_url && original.bild_ohne_logo_url);
  const pseudo = { ...original, render_spec: spec, logo_position: original.logo_position };
  const { bildUrl, bildOhneLogoUrl } = mitLogo
    ? await rerenderTextLayer({ existing: pseudo, job, kunde, targetFormat: original.format, overrides: positionen })
    : await (async () => {
        const withText = await renderTextOverlay({ baseBuffer: (await fetchAsBuffer(baseUrl)).buffer, format: original.format, stil: spec.text_stil, hook: spec.hook, accent, unten: spec.unten, overrides: positionen });
        return { bildUrl: await uploadCreativePng(withText, `${original.job_id}/${original.format}-txt-${Date.now()}-${rand()}.png`), bildOhneLogoUrl: null };
      })();
  return { bildUrl, bildOhneLogoUrl, spec, positionen };
}

/* Übersetzungs-Cache je Stelle + Sprache: gleicher deutscher Text → gleiche Übersetzung.
   Quelle sind die schon vorhandenen Sprachvarianten (älteste zuerst, inkl. Korrekturen
   im Editor). So bekommen Quadrat, Feed und Story derselben Creative-Familie denselben
   Hook, auch wenn die Vision-Lesung Zeilen anders umbricht. */
async function ladeUebersetzungsCache(jobId, sprache) {
  const cache = new Map();
  const { data } = await supabase.from('talentone_creatives').select('render_spec, created_at')
    .eq('job_id', jobId).eq('sprache', sprache).eq('archiviert', false).not('original_id', 'is', null)
    .order('created_at', { ascending: true });
  const merke = (de, ziel) => {
    const k = textSchluessel(de);
    if (k && String(ziel || '').trim() && !cache.has(k)) cache.set(k, String(ziel).trim());
  };
  for (const { render_spec: sp } of data || []) {
    const de = sp?.de_texte || {};
    if (sp?.kind === 'layout') { for (const k of LAYOUT_UEBERSETZ_SLOTS) merke(de[k], sp.slots?.[k]); continue; }
    merke(de.hook, sp?.hook);
    merke(de.stelle, sp?.unten?.stelle);
    merke(de.pill, sp?.unten?.pill);
  }
  return cache;
}

const zeilenZahl = (t) => String(t || '').split('\n').filter(z => z.trim()).length;
// Treffer aus dem Cache übernehmen (Hook/Textblock auf die DE-Zeilenzahl gebracht).
function ausCache(cache, deTexte) {
  const treffer = {}, offen = {};
  for (const [k, v] of Object.entries(deTexte || {})) {
    const c = cache.get(textSchluessel(v));
    if (c) treffer[k] = ['hook', 'textblock'].includes(k) ? aufZeilen(c, zeilenZahl(v)) : c;
    else offen[k] = v;
  }
  return { treffer, offen };
}
async function uebersetzeMitCache({ cache, felder, sprache, kontext }) {
  const { treffer, offen } = ausCache(cache, felder);
  const neu = Object.keys(offen).length ? await uebersetzeFelder({ felder: offen, sprache, kontext }) : {};
  return { ...neu, ...treffer };
}

// Eine Sprachvariante zu einem DE-Creative erzeugen und als neue Zeile speichern.
async function erzeugeSprachvariante({ original, job, kunde, sprache, methode = 'entfernen' }) {
  const ctx = sprachKontext(job, kunde);
  const spec = original.render_spec;
  const cache = await ladeUebersetzungsCache(original.job_id, sprache);
  let bildUrl, bildOhneLogoUrl = null, neuSpec, deTexte, zielTexte, textPositionen = spec?.kind ? (original.text_positionen || null) : null;

  if (spec?.kind === 'strikt') {
    deTexte = { hook: spec.hook || '' };
    zielTexte = await uebersetzeMitCache({ cache, felder: deTexte, sprache, kontext: ctx });
    neuSpec = { ...spec, hook: zielTexte.hook };
    // Gleiche Position wie DE, plus Gesichter-Check auf dem textfreien Basisbild.
    const gesichter = spec.base_url ? await findeGesichter({ bildUrl: spec.base_url }) : [];
    const platz = platziereHook({ format: original.format, hook: neuSpec.hook, stil: spec.text_stil, gesichter,
      start: mergePositionen('strikt', null, original.format, original.text_positionen).hook });
    Object.assign(neuSpec, { gesichter, hook_verschoben: platz.verschoben, hook_warnung: platz.warnung });
    if (platz.verschoben || original.text_positionen) textPositionen = { ...(original.text_positionen || {}), hook: platz.pos };
    ({ bildUrl, bildOhneLogoUrl } = await rerenderTextLayer({ existing: { ...original, render_spec: neuSpec }, job, kunde, targetFormat: original.format, overrides: textPositionen }));
  } else if (spec?.kind === 'layout') {
    deTexte = Object.fromEntries(LAYOUT_UEBERSETZ_SLOTS.filter(k => String(spec.slots?.[k] || '').trim()).map(k => [k, spec.slots[k]]));
    zielTexte = await uebersetzeMitCache({ cache, felder: deTexte, sprache, kontext: ctx });
    neuSpec = { ...spec, slots: { ...(spec.slots || {}), ...zielTexte } };
    ({ bildUrl } = await rerenderTextLayer({ existing: { ...original, render_spec: neuSpec }, job, kunde, targetFormat: original.format, overrides: original.text_positionen }));
  } else {
    const hookHinweis = (original.prompt || '').match(/Wortlaut:\s*"([^"]*)"/)?.[1] || (original.prompt || '').match(/Hook:\s*"([^"]*)"/)?.[1] || '';
    const gelesen = await liesUndUebersetzeKi({ bildUrl: original.bild_url, hookHinweis, sprache, kontext: ctx });
    deTexte = gelesen.de;
    // Familien-Konsistenz: schon übersetzte gleiche DE-Texte (z. B. Hook der Quadrat-
    // Fassung) gewinnen gegen die Einzel-Übersetzung dieses Formats.
    const { treffer } = ausCache(cache, { hook: deTexte.hook, stelle: deTexte.stelle, pill: deTexte.pill });
    zielTexte = { ...gelesen.uebersetzt, ...treffer };
    const r = await renderKiSprachvariante({ original, job, kunde, texte: zielTexte, methode,
      lage: { deBox: gelesen.hookBox } });
    bildUrl = r.bildUrl; bildOhneLogoUrl = r.bildOhneLogoUrl; neuSpec = r.spec; textPositionen = r.positionen;
  }
  neuSpec = { ...neuSpec, sprache, de_texte: deTexte };

  // Zugeordnete Ad-Copy: PL-Pendant der DE-Ad-Copy, falls schon übersetzt.
  let adcopyId = null;
  if (original.adcopy_id) {
    const { data: ac } = await supabase.from('talentone_adcopies').select('id').eq('original_id', original.adcopy_id).eq('sprache', sprache).maybeSingle();
    adcopyId = ac?.id || null;
  }
  const row = {
    job_id: original.job_id, format: original.format, typ: 'bild', status: 'fertig',
    bild_url: bildUrl, bild_ohne_logo_url: bildOhneLogoUrl,
    logo_position: original.logo_position || null, logo_weisse_flaeche: original.logo_weisse_flaeche !== false,
    ci_farben_strikt: original.ci_farben_strikt ?? null, text_stil: neuSpec.text_stil || original.text_stil || null,
    text_positionen: textPositionen,
    render_spec: neuSpec, sprache, original_id: original.id, adcopy_id: adcopyId,
    enthaelt_ki_personen: original.enthaelt_ki_personen ?? null,
    prompt: `Sprachvariante ${SPRACHEN[sprache].kurz} von Creative ${original.id.slice(0, 8)}`,
  };
  const { data, error } = await supabase.from('talentone_creatives').insert(row).select().single();
  if (error) throw new Error(`DB-Insert fehlgeschlagen: ${error.message}`);
  return data;
}

/* Übersetzungslauf als DB-Lauf (talentone_laeufe, typ 'uebersetzung').
   params: { sprache, methode, creative_ids: [DE-Originale] }. Idempotent: Originale,
   die schon eine Fassung in der Sprache haben, werden übersprungen; ein textfreies
   Basisbild aus einem abgebrochenen Versuch wird wiederverwendet (vorhandeneSprachBasis).
   Läuft nach einem Neustart über nimmOffeneLaeufeAuf() weiter. */
async function fuehreUebersetzungAus(lauf) {
  const { sprache, methode = 'entfernen', creative_ids = [] } = lauf.params || {};
  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', lauf.job_id).maybeSingle();
  if (!job) throw new Error('Job nicht gefunden.');
  const kunde = await ladeIdentitaet(job);
  const { data: originale } = await supabase.from('talentone_creatives').select('*').in('id', creative_ids);
  const byId = new Map((originale || []).map(c => [c.id, c]));
  const vorhandeneFassungen = async () => {
    const { data } = await supabase.from('talentone_creatives').select('original_id')
      .eq('job_id', lauf.job_id).eq('sprache', sprache).eq('archiviert', false).in('original_id', creative_ids);
    return new Set((data || []).map(v => v.original_id));
  };
  const schon = await vorhandeneFassungen();
  const gesamt = creative_ids.length;
  let fertig = creative_ids.filter(id => schon.has(id)).length;
  const fehler = [];
  await aktualisiereLauf(lauf.id, { fertig, gesamt, fehler: [] });
  // sequenziell: parallele Chromium-Renders mit großen Basisbildern liefen auf dem VPS in Timeouts
  for (const id of creative_ids) {
    if (schon.has(id)) continue;
    if (await istBeendet(lauf.id)) { console.log(`[uebersetzen] lauf ${lauf.id.slice(0, 8)} abgebrochen bei ${fertig}/${gesamt}.`); break; }
    const c = byId.get(id);
    if (!c || c.archiviert || !c.bild_url) { fehler.push({ creative_id: id, fehler: 'Original nicht mehr vorhanden oder archiviert.' }); continue; }
    try {
      await erzeugeSprachvariante({ original: c, job, kunde, sprache, methode });
      fertig++;
    } catch (err) {
      console.error(`[uebersetzen] ${id.slice(0, 8)}:`, err.message);
      fehler.push({ creative_id: id, fehler: friendlyOpenAIError(err) });
    }
    await aktualisiereLauf(lauf.id, { fertig, fehler });
  }
  console.log(`[uebersetzen] job ${lauf.job_id.slice(0, 8)} ${sprache}: ${fertig}/${gesamt} fertig, ${fehler.length} Fehler.`);
  await beendeLauf(lauf.id, { fertig, gesamt, fehler });
}
registriereLaufTyp('uebersetzung', fuehreUebersetzungAus);

// Kompatible Statusform fürs Frontend (vorher In-Memory-Objekt).
function uebersetzungsStatus(lauf) {
  if (!lauf) return null;
  return {
    lauf_id: lauf.id, status: lauf.status, sprache: lauf.params?.sprache || null,
    gesamt: lauf.gesamt, fertig: lauf.fertig, fehler: Array.isArray(lauf.fehler) ? lauf.fehler : [],
    laeuft: lauf.status === 'laeuft', gestartet: lauf.created_at, beendet: lauf.beendet_at || null,
  };
}

/* POST /api/creatives/uebersetzen  body: { job_id, sprache='pl', creative_ids?, methode? }
   Legt einen DB-Lauf an und startet ihn im Hintergrund; Status über GET
   /uebersetzen-status bzw. /api/laeufe. Bereits vorhandene Varianten (gleiches
   Original + Sprache) werden übersprungen. Übersteht Deploys/Neustarts. */
router.post('/uebersetzen', async (req, res) => {
  const { job_id, sprache = 'pl', creative_ids, methode = 'entfernen' } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  if (!istSprache(sprache)) return res.status(400).json({ error: `Sprache „${sprache}" wird nicht unterstützt.` });
  if (!['entfernen', 'neu'].includes(methode)) return res.status(400).json({ error: 'methode muss "entfernen" oder "neu" sein.' });
  const laufend = await aktiverLauf(job_id, 'uebersetzung');
  if (laufend) return res.status(409).json({ error: 'Für diese Stelle läuft bereits eine Übersetzung.', status: uebersetzungsStatus(laufend) });

  const { data: job } = await supabase.from('talentone_jobs').select('id').eq('id', job_id).maybeSingle();
  if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });

  let q = supabase.from('talentone_creatives').select('id, bild_url').eq('job_id', job_id).eq('archiviert', false)
    .eq('sprache', 'de').eq('status', 'fertig').eq('typ', 'bild');
  if (Array.isArray(creative_ids) && creative_ids.length) q = q.in('id', creative_ids);
  const { data: kandidaten, error } = await q.order('created_at', { ascending: true });
  if (error) return res.status(500).json({ error: error.message });
  const { data: vorhanden } = await supabase.from('talentone_creatives').select('original_id')
    .eq('job_id', job_id).eq('sprache', sprache).eq('archiviert', false).not('original_id', 'is', null);
  const schon = new Set((vorhanden || []).map(v => v.original_id));
  const offen = (kandidaten || []).filter(c => !schon.has(c.id) && c.bild_url);
  if (!offen.length) return res.status(200).json({ gestartet: false, hinweis: 'Keine offenen Creatives — alle haben schon eine Fassung in dieser Sprache.', uebersprungen: schon.size });

  let lauf;
  try {
    lauf = await starteLauf({ job_id, typ: 'uebersetzung', gesamt: offen.length,
      params: { sprache, methode, creative_ids: offen.map(c => c.id) }, gestartet_von: req.user?.email || null });
  } catch (err) { return res.status(500).json({ error: err.message }); }
  res.status(202).json({ gestartet: true, status: uebersetzungsStatus(lauf), uebersprungen: (kandidaten || []).length - offen.length });
  fuehreAus(lauf);
});

router.get('/uebersetzen-status', async (req, res) => {
  const lauf = req.query.job_id ? await letzterLauf(req.query.job_id, 'uebersetzung') : null;
  res.json({ status: uebersetzungsStatus(lauf), sprachen: Object.values(SPRACHEN).map(s => ({ code: s.code, label: s.label, kurz: s.kurz })) });
});

/* GET /api/creatives/:id/uebersetzung → Texte zum Bearbeiten (DE-Vorlage + Ziel). */
router.get('/:id/uebersetzung', async (req, res) => {
  const { data: c } = await supabase.from('talentone_creatives').select('*').eq('id', req.params.id).maybeSingle();
  if (!c) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (!c.sprache || c.sprache === 'de' || !c.render_spec?.kind) return res.status(409).json({ error: 'Kein übersetztes Creative.' });
  const spec = c.render_spec;
  let texte;
  if (spec.kind === 'layout') texte = Object.fromEntries(LAYOUT_UEBERSETZ_SLOTS.filter(k => spec.slots?.[k] != null && (spec.de_texte?.[k] != null || String(spec.slots[k]).trim())).map(k => [k, spec.slots[k]]));
  else {
    texte = { hook: spec.hook || '' };
    if (spec.unten) Object.assign(texte, { stelle: spec.unten.stelle || '', pill: spec.unten.pill || '', punkte: spec.unten.punkte || [] });
  }
  const de = spec.de_texte || {};
  const flach = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) ? v.join('\n') : v]));
  res.json({ kind: spec.kind, sprache: c.sprache, texte, de_texte: de, warnungen: laengenWarnungen(flach(de), flach(texte)), quelle: spec.quelle || null, methode: spec.methode || null });
});

/* PATCH /api/creatives/:id/uebersetzung  body: { texte: { hook?, stelle?, pill?, textblock?, punkte? }, methode? }
   Speichert editierte Übersetzung und rendert die Textebene neu (gleiche Positionen).
   methode:'neu' (nur KI-Varianten) → Basisbild textfrei NEU erzeugen (Fallback). */
router.patch('/:id/uebersetzung', async (req, res) => {
  const { texte = {}, methode } = req.body || {};
  const { data: c } = await supabase.from('talentone_creatives').select('*').eq('id', req.params.id).maybeSingle();
  if (!c) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (!c.sprache || c.sprache === 'de' || !c.render_spec?.kind) return res.status(409).json({ error: 'Nur übersetzte Creatives sind hier bearbeitbar.' });
  const str = (v) => (v == null ? undefined : String(v));
  const spec = { ...c.render_spec };
  if (spec.kind === 'layout') {
    const slots = { ...(spec.slots || {}) };
    for (const k of LAYOUT_UEBERSETZ_SLOTS) if (str(texte[k]) !== undefined) slots[k] = str(texte[k]);
    spec.slots = slots;
  } else {
    if (str(texte.hook) !== undefined) spec.hook = str(texte.hook);
    if (spec.unten) {
      const u = { ...spec.unten };
      if (str(texte.stelle) !== undefined) u.stelle = str(texte.stelle);
      if (str(texte.pill) !== undefined) u.pill = str(texte.pill);
      if (texte.punkte !== undefined) u.punkte = (Array.isArray(texte.punkte) ? texte.punkte : String(texte.punkte).split('\n')).map(p => String(p).trim()).filter(Boolean).slice(0, 5);
      spec.unten = u;
    }
  }
  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', c.job_id).single();
  const kunde = await ladeIdentitaet(job);
  try {
    let bildUrl, bildOhneLogoUrl = null, neuSpec = spec, textPositionen = c.text_positionen || null;
    if (methode === 'neu' || methode === 'entfernen') {
      if (spec.quelle !== 'ki-text-entfernt') return res.status(400).json({ error: 'Neues Basisbild nur für KI-Varianten.' });
      const { data: original } = await supabase.from('talentone_creatives').select('*').eq('id', c.original_id).maybeSingle();
      if (!original) return res.status(409).json({ error: 'Deutsches Original nicht mehr vorhanden.' });
      // Aktuelle Lage behalten (inkl. manueller Verschiebung); neue Szene → Gesichter neu.
      const r = await renderKiSprachvariante({ original, job, kunde, texte: { hook: spec.hook, ...(spec.unten || {}) }, methode,
        lage: { start: c.text_positionen?.hook || null, deBox: c.text_positionen?.hook ? null : spec.de_hook_box, gesichter: methode === 'neu' ? undefined : (spec.gesichter || []) } });
      bildUrl = r.bildUrl; bildOhneLogoUrl = r.bildOhneLogoUrl; textPositionen = r.positionen;
      if (spec.base_url && spec.base_url !== r.spec.base_url) await deleteFromStorage(spec.base_url).catch(() => {});
      neuSpec = { ...r.spec, de_hook_box: spec.de_hook_box || null, sprache: spec.sprache, de_texte: spec.de_texte };
    } else {
      // Längerer/kürzerer Text kann jetzt ein Gesicht überdecken → Check mit aktueller Lage als Start.
      if (spec.kind === 'strikt' && (spec.gesichter || []).length) {
        const platz = platziereHook({ format: c.format, hook: spec.hook, stil: spec.text_stil, unten: spec.unten, gesichter: spec.gesichter,
          start: mergePositionen('strikt', null, c.format, c.text_positionen).hook });
        Object.assign(spec, { hook_verschoben: platz.verschoben, hook_warnung: platz.warnung });
        if (platz.verschoben) textPositionen = { ...(c.text_positionen || {}), hook: platz.pos };
      }
      ({ bildUrl, bildOhneLogoUrl } = await rerenderTextLayer({ existing: { ...c, render_spec: spec }, job, kunde, targetFormat: c.format, overrides: textPositionen }));
    }
    const patch = { bild_url: bildUrl, render_spec: neuSpec, text_positionen: textPositionen };
    if (bildOhneLogoUrl) patch.bild_ohne_logo_url = bildOhneLogoUrl;
    const { data: updated, error } = await supabase.from('talentone_creatives').update(patch).eq('id', c.id).select().single();
    if (error) return res.status(500).json({ error: error.message });
    if (c.bild_url && c.bild_url !== bildUrl) await deleteFromStorage(c.bild_url).catch(() => {});
    if (bildOhneLogoUrl && c.bild_ohne_logo_url && c.bild_ohne_logo_url !== bildOhneLogoUrl) await deleteFromStorage(c.bild_ohne_logo_url).catch(() => {});
    res.json({ creative: updated });
  } catch (err) {
    console.error('[uebersetzung]', err.message);
    res.status(err.status || 500).json({ error: friendlyOpenAIError(err) });
  }
});

/* ═══════════════ Creative-Wizard V2 — Etappe 2 ═══════════════ */

// Lektorat: auf KI-Personen-Creatives sind Namens-/Identitätsclaims verboten
// (die Personen sind generisch, nicht real). Gibt einen Grund zurück oder null.
function identitaetsclaimGrund(spruch) {
  const s = String(spruch || '');
  if (/\b(ich hei[sß]e|mein name ist|ich bin\s+[A-ZÄÖÜ][a-zäöü]+)\b/i.test(s)) return 'Erste-Person-Namensnennung';
  if (/[„"][^"“]{1,60}[“"]\s*[–-]\s*[A-ZÄÖÜ][a-zäöü]+/.test(s)) return 'Zitat mit Namensnennung';
  if (/\b[A-ZÄÖÜ][a-zäöü]+\s+[A-ZÄÖÜ][a-zäöü]+,\s*(unser|unsere|mitarbeiter|kollege|kollegin|chef)/i.test(s)) return 'Namentliche Testimonial-Zuschreibung';
  return null;
}

/* ═══════════════ Creatives V2 · Modus „Eigene Anzeige“ (Foto + Typografie) ═══════════════
   1. GET  /v2/eigene-anzeige/ausgangslage?job_id   → Karte (Fakten, CTR/CPL, Creatives, Fotos, Farben)
   2. POST /v2/eigene-anzeige/motive { job_id, wunsch? } → 4 Motive (Entwurf, nichts gespeichert)
   3. POST /v2/eigene-anzeige/vorschau { job_id, motiv, format? } → PNG als data-URI (nichts gespeichert)
   4. POST /v2/eigene-anzeige/render { job_id, motive[] } → je Motiv 3 Creatives (render_spec.kind='eigene_anzeige')
   5. PATCH /:id/eigene-anzeige { motiv, alle_formate? } → Texte ändern, neu rendern (ganze Motiv-Gruppe) */
async function eaKontext(job_id) {
  const a = await ladeAusgangslage(job_id);
  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).maybeSingle();
  const kunde = await ladeIdentitaet(job);
  let logoBuffer = null;
  if (kunde?.logo_url || kunde?.logo_transparent_url) {
    try { logoBuffer = await resolveTransparentLogo(kunde); } catch (err) { console.warn('[eigene-anzeige] Logo:', err.message); }
  }
  return { a, job, kunde, logoBuffer };
}

router.get('/v2/eigene-anzeige/ausgangslage', async (req, res) => {
  const job_id = req.query.job_id;
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  try { res.json(await ladeAusgangslage(job_id)); }
  catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

router.post('/v2/eigene-anzeige/motive', async (req, res) => {
  const { job_id, wunsch } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  try {
    const a = await ladeAusgangslage(job_id);
    const r = await entwirfMotive(a, { wunsch: String(wunsch || '').slice(0, 600) });
    console.log(`[eigene-anzeige] Motive job=${job_id} tokens=${r.tokens.input}/${r.tokens.output} kosten=$${r.kosten_usd}`);
    res.json({ ...r, ausgangslage: a });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

router.post('/v2/eigene-anzeige/vorschau', async (req, res) => {
  const { job_id, motiv, format = 'quadrat' } = req.body || {};
  if (!job_id || !motiv) return res.status(400).json({ error: 'job_id und motiv sind Pflicht.' });
  try {
    const { a, logoBuffer } = await eaKontext(job_id);
    const m = normalisiereMotiv(motiv, a);
    const { bilder, freigabeFehlt } = await renderMotiv({ motiv: m, farben: a.farben, fotos: a.fotos, logoBuffer, formate: [EA_FORMATE.includes(format) ? format : 'quadrat'] });
    res.json({ motiv: m, freigabe_fehlt: freigabeFehlt, bild: `data:image/png;base64,${bilder[0].buffer.toString('base64')}` });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

/* Bildquelle b): Kundenfoto verbessert (lokal, Personen unverändert). Vorher/Nachher-URLs. */
router.post('/v2/eigene-anzeige/foto-verbessern', async (req, res) => {
  const { job_id, foto_id, freistellen = true } = req.body || {};
  if (!job_id || !foto_id) return res.status(400).json({ error: 'job_id und foto_id sind Pflicht.' });
  try {
    const a = await ladeAusgangslage(job_id);
    const foto = a.fotos.find(f => f.id === foto_id);
    if (!foto) return res.status(404).json({ error: 'Foto gehört nicht zu diesem Kunden.' });
    res.json(await verbessereFoto({ foto, jobId: job_id, freistellen: !!freistellen }));
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

/* Bildquelle c): KI-Bild ohne Text (gpt-image-2, 1 Bild, kostenpflichtig). */
router.post('/v2/eigene-anzeige/ki-bild', async (req, res) => {
  const { job_id, szene } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  try {
    const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).maybeSingle();
    if (!job) return res.status(404).json({ error: 'Stelle nicht gefunden.' });
    const kunde = await ladeIdentitaet(job);
    const { data: k } = await supabase.from('talentone_kunden').select('keine_ki_bilder').eq('id', job.kunde_id).maybeSingle();
    if (k?.keine_ki_bilder) return res.status(403).json({ error: 'Für diesen Kunden sind KI-Bilder deaktiviert.' });
    const r = await erzeugeKiBild({ job, kunde, szene, jobId: job_id });
    console.log(`[eigene-anzeige] KI-Bild ${job_id} erzeugt (gpt-image-2, 1536x1024)`);
    res.json(r);
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

// Fehlende Bild-Vorstufen vor dem Speichern nachziehen (verbessert lokal; KI nur mit Szene).
async function eaBildVorbereiten({ job_id, motiv, a }) {
  if (motiv.vorlage !== 'foto_oben') return motiv;
  if (motiv.bildquelle === 'verbessert' && !motiv.bild_verbessert_url && motiv.bildwahl) {
    const foto = a.fotos.find(f => f.id === motiv.bildwahl);
    const v = await verbessereFoto({ foto, jobId: job_id, freistellen: true });
    return { ...motiv, bild_verbessert_url: v.url };
  }
  if (motiv.bildquelle === 'ki' && !motiv.ki_bild_url) {
    const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).maybeSingle();
    const kunde = await ladeIdentitaet(job);
    const r = await erzeugeKiBild({ job, kunde, szene: motiv.szene, jobId: job_id });
    return { ...motiv, ki_bild_url: r.url, szene: r.szene };
  }
  return motiv;
}

async function eaSpeichern({ job_id, motiv, a, logoBuffer, gruppe, formate = EA_FORMATE }) {
  motiv = await eaBildVorbereiten({ job_id, motiv, a });
  const { bilder, freigabeFehlt } = await renderMotiv({ motiv, farben: a.farben, fotos: a.fotos, logoBuffer, formate });
  const out = [];
  for (const b of bilder) {
    const key = `eigene-anzeige/${job_id}/${gruppe}-${b.format}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.png`;
    const url = await uploadBuffer({ bucket: CREATIVES_BUCKET, path: key, buffer: b.buffer, contentType: 'image/png' });
    out.push({ format: b.format, bild_url: url });
  }
  const renderSpec = {
    kind: 'eigene_anzeige', gruppe, vorlage: motiv.vorlage, foto_id: motiv.bildwahl || null, bildquelle: motiv.bildquelle || 'original', motiv,
    farben: { haupt: a.farben.haupt, akzent: a.farben.akzent, quelle: a.farben.quelle },
    freigabe_fehlt: freigabeFehlt,
  };
  return { out, renderSpec, freigabeFehlt, motiv };
}

router.post('/v2/eigene-anzeige/render', async (req, res) => {
  const { job_id, motive } = req.body || {};
  if (!job_id || !Array.isArray(motive) || !motive.length) return res.status(400).json({ error: 'job_id und motive[] sind Pflicht.' });
  if (motive.length > 4) return res.status(400).json({ error: 'Höchstens 4 Motive je Lauf.' });
  try {
    const { a, logoBuffer } = await eaKontext(job_id);
    const angelegt = [];
    for (const roh of motive) {
      const motiv = normalisiereMotiv(roh, a);
      const gruppe = randomUUID();
      const { out, renderSpec } = await eaSpeichern({ job_id, motiv, a, logoBuffer, gruppe });
      const rows = out.map(o => ({
        job_id, format: o.format, typ: 'bild', status: 'fertig', bild_url: o.bild_url, bild_ohne_logo_url: null,
        prompt: `Eigene Anzeige · ${motiv.vorlage} · Hook: "${motiv.ueberschrift.replace(/\*/g, '').slice(0, 120)}"`,
        render_spec: renderSpec, referenzbild_id: motiv.bildwahl || null, quelle: 'eigene_anzeige',
      }));
      const { data, error } = await supabase.from('talentone_creatives').insert(rows).select();
      if (error) return res.status(500).json({ error: `DB-Insert fehlgeschlagen: ${error.message}` });
      angelegt.push(...(data || []));
    }
    res.status(201).json({ creatives: angelegt });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

router.patch('/:id/eigene-anzeige', async (req, res) => {
  const { motiv: neu, alle_formate = true } = req.body || {};
  try {
    const { data: c } = await supabase.from('talentone_creatives').select('*').eq('id', req.params.id).maybeSingle();
    if (!c || c.render_spec?.kind !== 'eigene_anzeige') return res.status(404).json({ error: 'Kein Creative im Modus „Eigene Anzeige“.' });
    const { a, logoBuffer } = await eaKontext(c.job_id);
    const motiv = normalisiereMotiv({ ...c.render_spec.motiv, ...(neu || {}) }, a);
    const gruppe = c.render_spec.gruppe;
    let ziele = [c];
    if (alle_formate && gruppe) {
      const { data = [] } = await supabase.from('talentone_creatives').select('*').eq('job_id', c.job_id).neq('archiviert', true).eq('render_spec->>gruppe', gruppe);
      ziele = data?.length ? data : [c];
    }
    const { out, renderSpec } = await eaSpeichern({ job_id: c.job_id, motiv, a, logoBuffer, gruppe: gruppe || randomUUID(), formate: ziele.map(z => z.format) });
    const aktualisiert = [];
    for (const z of ziele) {
      const o = out.find(x => x.format === z.format);
      const { data } = await supabase.from('talentone_creatives').update({
        bild_url: o.bild_url, render_spec: renderSpec, referenzbild_id: motiv.bildwahl || null,
        prompt: `Eigene Anzeige · ${motiv.vorlage} · Hook: "${motiv.ueberschrift.replace(/\*/g, '').slice(0, 120)}"`,
      }).eq('id', z.id).select().maybeSingle();
      if (data) aktualisiert.push(data);
    }
    res.json({ creatives: aktualisiert });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

/* ═══════════════ Creatives V2 · Bildquelle „Konzept nachbauen“ ═══════════════
   1. POST /v2/konzept/lesen { job_id, referenz } → Texte der Referenz, Faktenliste, Fußzeile (Vorschlag)
   2. POST /v2/konzept/start { job_id, referenz, texte[{alt,neu}], fuss, trotzdem? } → DB-Lauf, 3 Bilder
   referenz: { creative_id } | { foto_id } | { upload_url } (upload: data-URI nur bei „lesen“) */
const KONZEPT_REF = `/storage/v1/object/public/${CREATIVES_BUCKET}/konzept/`;
const fehlerMit = (status, msg) => Object.assign(new Error(msg), { status });

async function konzeptKontext(job_id, referenz) {
  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).maybeSingle();
  if (!job) throw fehlerMit(404, 'Stelle nicht gefunden.');
  const kunde = await ladeIdentitaet(job);
  if (kunde?.keine_ki_bilder) throw fehlerMit(403, 'Für diesen Kunden sind KI-Bilder deaktiviert.');
  let url = null, foto = null, freigabeFehlt = false;
  if (referenz?.creative_id) {
    const { data: c } = await supabase.from('talentone_creatives').select('id, job_id, typ, bild_url, render_spec').eq('id', referenz.creative_id).maybeSingle();
    if (!c?.bild_url || c.job_id !== job.id || c.typ === 'video') throw fehlerMit(404, 'Entwurf nicht gefunden.');
    url = c.bild_url; freigabeFehlt = !!c.render_spec?.freigabe_fehlt;
  } else if (referenz?.foto_id) {
    ({ data: foto } = await supabase.from('talentone_referenzbilder').select('*').eq('id', referenz.foto_id).maybeSingle());
    if (!foto?.bild_url || foto.kunde_id !== job.kunde_id) throw fehlerMit(404, 'Bild gehört nicht zu diesem Kunden.');
    const f = fotoFreigabe(foto);
    if (f.status === 'gesperrt') throw fehlerMit(403, 'Dieses Bild hat der Kunde gesperrt.');
    if (foto.ki_verarbeitung_erlaubt === false) throw fehlerMit(403, 'Für dieses Bild ist KI-Verarbeitung gesperrt.');
    url = foto.bild_url; freigabeFehlt = foto.hat_person === true && f.status !== 'ok';
  } else if (typeof referenz?.upload_url === 'string') {
    if (!referenz.upload_url.startsWith(`${process.env.SUPABASE_URL}${KONZEPT_REF}${job.id}/`)) throw fehlerMit(400, 'Ungültiges Referenzbild.');
    url = referenz.upload_url;
  } else throw fehlerMit(400, 'Referenzbild fehlt.');
  return { job, kunde, url, foto, freigabeFehlt };
}

router.post('/v2/konzept/lesen', async (req, res) => {
  const { job_id, upload } = req.body || {};
  let { referenz } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  try {
    if (upload) {
      const m = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/i.exec(String(upload));
      if (!m) throw fehlerMit(400, 'Bitte ein Bild hochladen (JPG, PNG oder WebP).');
      const { data: job } = await supabase.from('talentone_jobs').select('id').eq('id', job_id).maybeSingle();
      if (!job) throw fehlerMit(404, 'Stelle nicht gefunden.');
      const n = await normalizeImageForStorage(Buffer.from(m[1], 'base64'), { label: 'Referenzbild' });
      referenz = { upload_url: await uploadBuffer({ bucket: CREATIVES_BUCKET, path: `konzept/${job.id}/referenz-${randomUUID()}.${n.ext}`, buffer: n.buffer, contentType: n.contentType }) };
    }
    const { job, kunde, url, freigabeFehlt } = await konzeptKontext(job_id, referenz);
    const { texte: gelesen } = await liesBildtexte((await fetchAsBuffer(url)).buffer);
    const fakten = faktenliste(job);
    res.json({
      referenz, referenz_url: url, freigabe_fehlt: freigabeFehlt,
      texte: gelesen.filter(t => t.rolle === 'inhalt').map(t => ({ alt: t.text, neu: t.text })),
      fakten,
      fuss: { titel: job.stelle || '', kunde: kunde?.firmenname || '', ort: anzeigeOrt(job), cta: 'Jetzt bewerben ↗' },
    });
  } catch (err) { res.status(err instanceof UnsupportedImageError ? 400 : err.status || 500).json({ error: err.userMessage || err.message }); }
});

router.post('/v2/konzept/start', async (req, res) => {
  const { job_id, referenz, trotzdem } = req.body || {};
  if (!job_id) return res.status(400).json({ error: 'job_id ist Pflicht.' });
  try {
    const str = (v, n) => String(v ?? '').trim().slice(0, n);
    const texte = (Array.isArray(req.body.texte) ? req.body.texte : []).slice(0, 60).map(t => ({ alt: str(t?.alt, 300), neu: str(t?.neu, 300) })).filter(t => t.alt);
    const f = req.body.fuss || {};
    const fuss = { titel: str(f.titel, 120), kunde: str(f.kunde, 120), ort: str(f.ort, 80), cta: str(f.cta, 60) };
    if (!texte.some(t => t.neu)) throw fehlerMit(400, 'Keine Bildtexte angegeben.');
    if (!fuss.titel) throw fehlerMit(400, 'Der Titel der Fußzeile fehlt.');
    const { job } = await konzeptKontext(job_id, referenz);
    // Vor den kostenpflichtigen Bildern: Zahlen ohne Beleg melden.
    const punkte = pruefeZahlen(texte.map(t => t.neu).filter(Boolean), faktenliste(job));
    if (punkte.length && !trotzdem) return res.status(409).json({ error: 'Zahlen ohne Beleg in den Stellenangaben.', punkte });
    if (await aktiverLauf(job_id, 'creatives')) throw fehlerMit(409, 'Für diese Stelle läuft bereits eine Bild-Erstellung.');
    const lauf = await starteLauf({ job_id, typ: 'creatives', gesamt: KONZEPT_REIHENFOLGE.length, params: { konzept: { gruppe: randomUUID(), referenz, texte, fuss } }, gestartet_von: req.user?.email || null });
    res.status(202).json({ lauf_id: lauf.id });
    fuehreAus(lauf);
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

// Master 4:5 zuerst, danach 1:1 und 9:16 gleichzeitig (je Bild rund 2 Minuten). Nach einem Neustart werden fertige Formate übersprungen.
async function fuehreKonzeptAus(lauf) {
  const { gruppe, referenz, texte, fuss } = lauf.params.konzept;
  const { job, kunde, url, foto, freigabeFehlt } = await konzeptKontext(lauf.job_id, referenz);
  const farben = await ermittleFarben(kunde);
  const logoBuffer = kunde?.logo_url || kunde?.logo_transparent_url ? await resolveTransparentLogo(kunde) : null;
  const fakten = faktenliste(job);
  const { data: vorhanden } = await supabase.from('talentone_creatives').select('id, format, render_spec').eq('job_id', job.id).eq('render_spec->>gruppe', gruppe);
  const fertigeFormate = new Map((vorhanden || []).map(c => [c.format, c]));
  const fehler = [];
  let fertig = fertigeFormate.size;
  let master = fertigeFormate.has('feed') ? (await fetchAsBuffer(fertigeFormate.get('feed').render_spec.basis_url)).buffer : null;
  const baue = async (format) => {
    if (fertigeFormate.has(format) || await istBeendet(lauf.id)) return;
    try {
      if (format !== 'feed' && !master) throw new Error('4:5-Vorlage fehlt.');
      const flaeche = await erzeugeFlaeche({ format, quelle: format === 'feed' ? (await fetchAsBuffer(url)).buffer : master, texte });
      if (format === 'feed') master = flaeche;
      const bild = await setzeFusszeile({ format, flaeche, fuss, farben, logoBuffer });
      const pruefung = await pruefeBild({ format, bild, texte, fuss, fakten });
      const lade = (art, buffer) => uploadBuffer({ bucket: CREATIVES_BUCKET, path: `konzept/${job.id}/${gruppe}-${format}-${art}.png`, buffer, contentType: 'image/png' });
      const basis_url = await lade('basis', flaeche);
      const { error } = await supabase.from('talentone_creatives').insert({
        job_id: job.id, format, typ: 'bild', status: 'fertig', bild_url: await lade('fertig', bild), bild_ohne_logo_url: null,
        prompt: `Konzept nachgebaut · Hook: "${(texte.find(t => t.neu)?.neu || '').slice(0, 120)}"`, quelle: 'konzept', referenzbild_id: foto?.id || null,
        render_spec: { kind: 'konzept', gruppe, referenz, referenz_url: url, basis_url, texte, fuss, farben: { haupt: farben.haupt, akzent: farben.akzent }, pruefung, freigabe_fehlt: freigabeFehlt },
      });
      if (error) throw new Error(`DB-Insert: ${error.message}`);
      fertig++;
    } catch (err) {
      console.error(`[konzept] ${format}:`, err.message);
      fehler.push({ fehler: `${format}: ${String(err.message || err).slice(0, 300)}` });
    }
    await aktualisiereLauf(lauf.id, { fertig, fehler });
  };
  const [erstes, ...weitere] = KONZEPT_REIHENFOLGE;
  await baue(erstes);
  await Promise.all(weitere.map(baue));
  await beendeLauf(lauf.id, { fertig, fehler });
}

/* POST /api/creatives/v2/szenen-komposition
   body: { job_id, foto_id, spruch?, text_stil?, format?, kunde_informiert_bestaetigt? }
   Setzt generische KI-Personen in ein personenloses Eigenfoto. Gesperrt, wenn das
   Foto ki_verarbeitung_erlaubt=false hat. Erste Nutzung pro Kunde → Bestätigung nötig. */
router.post('/v2/szenen-komposition', async (req, res) => {
  const { job_id, foto_id, spruch, text_stil, format = 'quadrat', kunde_informiert_bestaetigt } = req.body || {};
  if (!job_id || !foto_id) return res.status(400).json({ error: 'job_id und foto_id sind Pflicht.' });
  const grund = identitaetsclaimGrund(spruch);
  if (grund) return res.status(400).json({ error: `Lektorat: Namens-/Identitätsclaim auf KI-Personen-Creative nicht erlaubt (${grund}). Bitte neutralen Spruch ohne echten Namen.` });
  try {
    const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', job_id).maybeSingle();
    if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });
    const kunde = await ladeIdentitaet(job);
    const { data: foto } = await supabase.from('talentone_referenzbilder').select('*').eq('id', foto_id).maybeSingle();
    if (!foto?.bild_url) return res.status(404).json({ error: 'Foto nicht gefunden.' });
    if (foto.kunde_freigabe === 'nein') return res.status(403).json({ error: 'Dieses Foto hat der Kunde gesperrt und darf nicht verwendet werden.' });
    if (foto.ki_verarbeitung_erlaubt === false) return res.status(403).json({ error: 'Für dieses Foto ist KI-Verarbeitung gesperrt (nur lokale Verarbeitung erlaubt).' });

    // Erste Nutzung pro Kunde: Bestätigung „Kunde ist informiert".
    if (!kunde?.ki_personen_informiert_am && !kunde_informiert_bestaetigt) {
      return res.status(409).json({ needs_confirm: true, error: 'Erste Szenen-Komposition für diesen Kunden: Bitte bestätigen, dass der Kunde über den Einsatz generischer KI-Personen informiert ist.' });
    }
    if (!kunde?.ki_personen_informiert_am && kunde_informiert_bestaetigt) {
      await supabase.from('talentone_kunden').update({ ki_personen_informiert_am: new Date().toISOString() }).eq('id', kunde.id);
    }

    const { bildUrl, bildOhneLogoUrl } = await generateSzenenKomposition({ job, kunde, fotoUrl: foto.bild_url, spruch, format, textStil: text_stil || null });
    const { data: created, error: insErr } = await supabase.from('talentone_creatives').insert({
      job_id, format, typ: 'bild', bild_url: bildUrl, bild_ohne_logo_url: bildOhneLogoUrl || null,
      status: 'fertig', enthaelt_ki_personen: true,
      prompt: `Szenen-Komposition (KI-Personen) · Hook: "${(spruch || '').slice(0, 80)}"`,
    }).select().single();
    if (insErr) return res.status(500).json({ error: insErr.message });
    res.status(201).json({ creative: created });
  } catch (err) {
    console.error('[szenen-komposition]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* POST /api/creatives/:id/reel-v2 — 10s-Story-Video (ffmpeg Ken-Burns) aus einem
   fertigen Eigenes-Foto-/Vorlagen-Creative. Testphase: nur Admins.
   Zweistufig (getrennte Ebenen): nur das Hintergrundfoto zoomt (9:16), darüber die
   statische, scharfe Overlay-Ebene — Slots im 9:16-Layout neu gesetzt (Safe-Zone).
   Fallback auf das 1:1-Komposit-Zoomen, wenn keine getrennten Quellen (render_spec)
   vorliegen (Alt-Creatives). */
router.post('/:id/reel-v2', async (req, res) => {
  if (!isAdminEmail(req.user?.email)) return res.status(403).json({ error: 'Reel-Ableitung ist in der Testphase nur für Admins.' });
  const { data: c } = await supabase.from('talentone_creatives').select('*').eq('id', req.params.id).maybeSingle();
  if (!c) return res.status(404).json({ error: 'Creative nicht gefunden.' });
  if (c.typ === 'video') return res.status(400).json({ error: 'Quelle ist bereits ein Video.' });
  if (!c.bild_url) return res.status(400).json({ error: 'Creative hat kein Bild.' });

  const spec = c.render_spec;
  try {
    let url, hinweis = null;

    if (spec?.kind === 'layout') {
      // Getrennte Ebenen aus dem Layout-Spec im 9:16-Format rendern.
      const ctx = await prepLayoutContext({ job_id: c.job_id, vorlage: spec.vorlage, foto_id: spec.foto_id, slots: spec.slots || {}, freisteller: spec.freisteller !== false });
      const strikt = !!ctx.kunde?.ci_farben_strikt;
      const [bgBuffer, overlayBuffer] = await Promise.all([
        renderLayoutLayerBuffer({ vorlage: spec.vorlage, kunde: ctx.kunde, fotoUri: ctx.fotoUri, cutoutUri: ctx.cutoutUri, logoUri: ctx.logoUri, slots: ctx.slots, format: 'story', layer: 'bg', strikt }),
        renderLayoutLayerBuffer({ vorlage: spec.vorlage, kunde: ctx.kunde, fotoUri: ctx.fotoUri, cutoutUri: ctx.cutoutUri, logoUri: ctx.logoUri, slots: ctx.slots, format: 'story', layer: 'overlay', strikt }),
      ]);
      ({ url } = await generateReelLayered({ bgBuffer, overlayBuffer, jobId: c.job_id }));
    } else if (spec?.kind === 'strikt' && spec.base_url) {
      // Hintergrund = textfreies Motiv (zoomt); Overlay = Schriftzug im 9:16 (statisch).
      const { data: job } = await supabase.from('talentone_jobs').select('kunde_id, anonym').eq('id', c.job_id).maybeSingle();
      const kunde = await ladeIdentitaet(job);
      const accent = spec.accent || pickFillColor(kunde?.farben);
      const overlayBuffer = await renderTextOverlay({ overlayOnly: true, format: 'story', stil: spec.text_stil, hook: spec.hook, accent });
      ({ url } = await generateReelLayered({ bgUrl: spec.base_url, overlayBuffer, jobId: c.job_id }));
    } else {
      // Fallback: ganzes Creative als Ken-Burns (Overlay zoomt mit) + Hinweis.
      ({ url } = await generateReelFromCreative({ bildUrl: c.bild_url, jobId: c.job_id }));
      hinweis = 'Keine getrennten Quellen (Alt-Creative) — ganzes Bild gezoomt; Textränder können beschnitten wirken.';
    }

    const { data: created, error: insErr } = await supabase.from('talentone_creatives').insert({
      job_id: c.job_id, format: 'story', typ: 'video', bild_url: url, parent_id: c.id,
      status: 'fertig', enthaelt_ki_personen: !!c.enthaelt_ki_personen,
      prompt: 'Story-Video (ffmpeg Ken-Burns, 10s) aus Creative ' + c.id,
    }).select().single();
    if (insErr) return res.status(500).json({ error: insErr.message });
    res.status(201).json({ creative: created, hinweis });
  } catch (err) {
    console.error('[reel-v2]', err.message);
    res.status(500).json({ error: err.message });
  }
});

export default router;

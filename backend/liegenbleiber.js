// Liegenbleiber-Wächter für Stellen in Vorbereitung.
//
// Je Stelle wird genau EINE aktuelle Stufe bestimmt (a–f, siehe
// liegenbleiber-regeln.js), dazu der Zeitpunkt, seit dem sie gilt, und die
// verstrichenen Werktage. Daraus entstehen:
//   - die Liste „Liegt zu lange" (Heute-Kachel, Kanban-Badge) — live berechnet
//   - einmal täglich Mails: Warnung / Eskalation an die Empfänger, Stufe b
//     zusätzlich eine Erinnerung an den Kunden. Je Stelle+Stufe+Anlass höchstens
//     einmal (talentone_liegenbleiber_meldungen). Keine Mails am Wochenende.
//     Kunden-Erinnerungen ruhen zusätzlich vom 23.12. bis 06.01. (Feiertagssperre).
//   - Pause je Stelle („Warten auf Kunde bis <Datum>"): bis einschließlich Datum
//     still, danach zählen nur Werktage NACH dem Pausenende.

import { supabase } from './supabase.js';
import { berlinZeit, feiertagssperre, protokolliereLauf } from './zeitplan.js';
import {
  STUFEN, STATUS_VORBEREITUNG, LIVE_FENSTER_TAGE, CHECKLISTE_KRITISCH,
  EMPFAENGER_SETTING, EMPFAENGER_DEFAULT, BETREFF_ESKALATION_PREFIX,
  LAUF_STUNDE, KUNDE_ERINNERUNG_MAX_WERKTAGE, AUSNAHME_KUNDE_ENTHAELT, ERSTLAUF_SETTING,
} from './liegenbleiber-regeln.js';

const INSIDE_BASE = process.env.INSIDE_BASE_URL || 'https://inside.talent-one.de';

/* ───────────── Datum / Werktage (Europe/Berlin) ───────────── */

// 'YYYY-MM-DD' des Kalendertags in Berlin.
export function berlinTag(d = new Date()) {
  return new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
}
function addTage(tag, n) {
  const d = new Date(`${tag}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function osterSonntag(jahr) {
  const a = jahr % 19, b = Math.floor(jahr / 100), c = jahr % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const monat = Math.floor((h + l - 7 * m + 114) / 31), tag = ((h + l - 7 * m + 114) % 31) + 1;
  return `${jahr}-${String(monat).padStart(2, '0')}-${String(tag).padStart(2, '0')}`;
}
const _feiertage = new Map();
// Bundesweite gesetzliche Feiertage (keine Landes-Feiertage).
export function feiertage(jahr) {
  if (_feiertage.has(jahr)) return _feiertage.get(jahr);
  const os = osterSonntag(jahr);
  const set = new Set([
    `${jahr}-01-01`, `${jahr}-05-01`, `${jahr}-10-03`, `${jahr}-12-25`, `${jahr}-12-26`,
    addTage(os, -2), addTage(os, 1), addTage(os, 39), addTage(os, 50),
  ]);
  _feiertage.set(jahr, set);
  return set;
}
export function istWerktag(tag) {
  const wd = new Date(`${tag}T12:00:00Z`).getUTCDay();
  if (wd === 0 || wd === 6) return false;
  return !feiertage(Number(tag.slice(0, 4))).has(tag);
}
// Werktage NACH `vonTag` bis einschließlich `bisTag` (gleicher Tag = 0).
export function werktageZwischen(vonTag, bisTag) {
  if (!vonTag || !bisTag || bisTag <= vonTag) return 0;
  let n = 0;
  for (let t = addTage(vonTag, 1); t <= bisTag; t = addTage(t, 1)) if (istWerktag(t)) n++;
  return n;
}

/* ───────────── Stufe je Stelle bestimmen (rein, testbar) ───────────── */

/**
 * @param {object} s  Snapshot einer Stelle:
 *   { projektStatus, jobCreatedAt, letzteRunde:{at,runde}|null,
 *     review:{status,updated_at,manuell_beantwortet,reminder_intern_gesendet_at}|null,
 *     letztesCreativeAt|null, funnelLive:bool, kampagneZugeordnet:bool,
 *     checklisteOffen:bool, liveSeit|null }
 * @returns {{stufe, seit}|null}
 */
export function bestimmeStufe(s) {
  const vorbereitung = STATUS_VORBEREITUNG.includes(s.projektStatus);
  const live = s.projektStatus === 'live';
  // e) Funnel live, aber Kampagne fehlt oder kritische Checkliste offen.
  const stufeE = () => ((!s.kampagneZugeordnet || s.checklisteOffen) && s.liveSeit)
    ? { stufe: 'live_ohne_kampagne', seit: s.liveSeit } : null;

  if (live) return s.funnelLive ? stufeE() : null;
  if (!vorbereitung) return null;

  // In Vorbereitung hat der Review-Stand Vorrang: eine hinterlegte Funnel-/
  // Karriereseiten-URL heißt noch nicht, dass die Stelle durch ist.
  const r = s.review;
  const runde = s.letzteRunde;
  // Reaktion des Kunden gehört zur aktuellen Runde, wenn sie nach deren Versand kam.
  const reaktionZurRunde = r && runde && r.updated_at && r.updated_at >= runde.at;

  // c) Freigegeben → Funnel nicht live (c) bzw. live, aber Kampagne/Checkliste offen (e).
  if (r?.status === 'freigegeben' && (!runde || reaktionZurRunde)) {
    return s.funnelLive ? stufeE() : { stufe: 'freigabe_funnel_nicht_live', seit: r.updated_at };
  }
  // d) Änderungswünsche, keine neue Runde seitdem.
  if (r?.status === 'aenderungen' && (!runde || reaktionZurRunde)) {
    return { stufe: 'aenderungen_ohne_runde', seit: r.updated_at };
  }
  // b) Runde versendet, keine Reaktion.
  if (runde) {
    if (r?.manuell_beantwortet && reaktionZurRunde) return null;
    return { stufe: 'review_ohne_reaktion', seit: runde.at };
  }
  // a) Creatives fertig, aber noch nie eine Runde versendet.
  if (s.letztesCreativeAt) return { stufe: 'creatives_ohne_review', seit: s.letztesCreativeAt };
  // Ohne Review-Strecke, Funnel aber schon live (z. B. Kunde liefert eigene Creatives).
  if (s.funnelLive) return stufeE();
  // f) Nichts passiert: kein Creative, keine Runde, kein Funnel.
  if (!s.funnelVorhanden) return { stufe: 'ohne_bewegung', seit: s.jobCreatedAt };
  return null;
}

// Werktage unter Berücksichtigung der Pause. Liefert null, solange pausiert.
export function werktageMitPause(seitIso, pauseBis, heute = berlinTag()) {
  if (pauseBis && pauseBis >= heute) return null;
  let von = berlinTag(seitIso);
  if (pauseBis && pauseBis > von) von = pauseBis;
  return werktageZwischen(von, heute);
}

export function ebeneFuer(stufe, werktage) {
  const r = STUFEN[stufe];
  if (!r || werktage == null) return null;
  if (r.eskalation != null && werktage >= r.eskalation) return 'eskalation';
  if (r.warnung != null && werktage >= r.warnung) return 'warnung';
  if (r.kunde != null && werktage >= r.kunde) return 'kunde_erinnert';
  return null;
}

/* ───────────── Daten laden ───────────── */

async function inChunks(table, select, col, ids, mod) {
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    let q = supabase.from(table).select(select).in(col, ids.slice(i, i + 200));
    if (mod) q = mod(q);
    const { data, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...(data || []));
  }
  return out;
}

async function ladeSnapshots() {
  const heute = berlinTag();
  const { data: projekte = [], error } = await supabase.from('talentone_projekte')
    .select('id, status, verantwortlich, live_termin, start_datum')
    .in('status', [...STATUS_VORBEREITUNG, 'live']);
  if (error) throw new Error(`projekte: ${error.message}`);
  const projektById = Object.fromEntries(projekte.map(p => [p.id, p]));
  const projektIds = projekte.map(p => p.id);
  if (!projektIds.length) return [];

  const jobs = await inChunks('talentone_jobs',
    'id, stelle, kunde_id, projekt_id, created_at, review_token, golive_checkliste, meta_zuordnung, liegen_pause_bis, liegen_pause_grund',
    'projekt_id', projektIds);
  const jobIds = jobs.map(j => j.id);
  if (!jobIds.length) return [];

  const kundenIds = [...new Set(jobs.map(j => j.kunde_id).filter(Boolean))];
  const [kunden, versand, reviews, creatives, funnels, kampJob, kampProj, setJob, setProj, beob] = await Promise.all([
    inChunks('talentone_kunden', 'id, firmenname, email, archiviert', 'id', kundenIds),
    inChunks('talentone_versand', 'job_id, typ, created_at', 'job_id', jobIds,
      q => q.or('typ.like.entwurf_runde_%,typ.eq.entwurf_reminder,typ.eq.kampagne_live')),
    inChunks('talentone_reviews', 'id, job_id, runde, status, updated_at, manuell_beantwortet, reminder_intern_gesendet_at, kontext', 'job_id', jobIds,
      q => q.eq('kontext', 'entwurf')),
    inChunks('talentone_creatives', 'job_id, created_at, status, archiviert', 'job_id', jobIds),
    inChunks('talentone_funnels', 'job_id, veroeffentlicht, extern_url, manual_webhook_done, manual_pixel_done, sprache', 'job_id', jobIds),
    inChunks('talentone_meta_kampagnen', 'job_id', 'job_id', jobIds, q => q.not('ignoriert', 'is', true)),
    inChunks('talentone_meta_kampagnen', 'projekt_id', 'projekt_id', projektIds, q => q.not('ignoriert', 'is', true)),
    inChunks('talentone_meta_adsets', 'job_id', 'job_id', jobIds),
    inChunks('talentone_meta_adsets', 'projekt_id', 'projekt_id', projektIds),
    inChunks('talentone_liegenbleiber_beobachtung', 'job_id, stufe, erstmals_am', 'job_id', jobIds),
  ]);

  const kundeById = Object.fromEntries(kunden.map(k => [k.id, k]));
  const mitKampagne = new Set([...kampJob.map(x => x.job_id), ...setJob.map(x => x.job_id)].filter(Boolean));
  const projMitKampagne = new Set([...kampProj.map(x => x.projekt_id), ...setProj.map(x => x.projekt_id)].filter(Boolean));
  const beobByKey = Object.fromEntries(beob.map(b => [`${b.job_id}::${b.stufe}`, b.erstmals_am]));

  const grp = (rows) => { const m = {}; for (const r of rows) (m[r.job_id] ||= []).push(r); return m; };
  const versandBy = grp(versand), reviewsBy = grp(reviews), creativesBy = grp(creatives), funnelsBy = grp(funnels);

  const out = [];
  for (const j of jobs) {
    const p = projektById[j.projekt_id];
    const k = kundeById[j.kunde_id];
    if (!p || !k || k.archiviert) continue;
    if ((k.firmenname || '').includes(AUSNAHME_KUNDE_ENTHAELT)) continue;  // Testkunden

    const v = versandBy[j.id] || [];
    const runden = v.filter(x => x.typ.startsWith('entwurf_runde_'))
      .map(x => ({ at: x.created_at, runde: Number(x.typ.replace('entwurf_runde_', '')) || 0 }))
      .sort((a, b) => (a.at < b.at ? 1 : -1));
    const letzteRunde = runden[0] || null;
    const kundenErinnerungen = v.filter(x => x.typ === 'entwurf_reminder').map(x => x.created_at);
    const liveMails = v.filter(x => x.typ === 'kampagne_live').map(x => x.created_at).sort();

    const review = (reviewsBy[j.id] || []).sort((a, b) => (b.runde || 0) - (a.runde || 0))[0] || null;
    const cr = (creativesBy[j.id] || []).filter(c => !c.archiviert && c.status === 'fertig').map(c => c.created_at).sort();
    const fs = funnelsBy[j.id] || [];
    const funnelLive = fs.some(f => f.veroeffentlicht || (f.extern_url || '').trim());
    const fDe = fs.find(f => (f.sprache || 'de') === 'de') || fs[0] || null;

    const cl = (j.golive_checkliste && typeof j.golive_checkliste === 'object') ? j.golive_checkliste : {};
    const legacy = { webhook_eingetragen: !!fDe?.manual_webhook_done, pixel_hinterlegt: !!fDe?.manual_pixel_done };
    const checklisteOffen = CHECKLISTE_KRITISCH.some(key => !(cl[key]?.done || (!(key in cl) && legacy[key])));
    const kampagneZugeordnet = mitKampagne.has(j.id) || projMitKampagne.has(p.id)
      || !!(j.meta_zuordnung && Object.keys(j.meta_zuordnung || {}).length);

    // Live-Fenster: Stufe e nur für frisch live gegangene Stellen.
    // „live seit": Erstbeobachtung > Live-Mail/Live-Termin > heute neu beobachtet.
    const liveDatum = liveMails[0] || p.live_termin || p.start_datum || null;
    const liveFensterAus = p.status === 'live'
      && (!liveDatum || berlinTag(liveDatum) < addTage(heute, -LIVE_FENSTER_TAGE));
    const liveSeit = beobByKey[`${j.id}::live_ohne_kampagne`]
      || (p.status === 'live' && liveDatum ? new Date(liveDatum).toISOString() : null);

    out.push({
      job: j, projekt: p, kunde: k,
      snap: {
        projektStatus: p.status, jobCreatedAt: j.created_at, letzteRunde, review,
        letztesCreativeAt: cr[cr.length - 1] || null,
        funnelLive, funnelVorhanden: fs.length > 0,
        kampagneZugeordnet, checklisteOffen,
        liveSeit: funnelLive ? (liveSeit || '__neu__') : null,
        liveFensterAus,
      },
      kundenErinnerungen,
    });
  }
  return out;
}

/* ───────────── Liste „Liegt zu lange" ───────────── */

function linkFuer(job, stufe) {
  const tab = STUFEN[stufe]?.tab || 'stelle';
  return `${INSIDE_BASE}/kunden/${job.kunde_id}/jobs/${job.id}/${tab}`;
}

/**
 * Berechnet alle Stellen mit aktiver Stufe. `nurFaellige` = nur solche, die
 * mindestens die erste Schwelle erreicht haben (Kachel/Badge).
 * Neue Erstbeobachtungen (Stufe e) werden nur mit `merken=true` gespeichert.
 */
export async function berechneLiegenbleiber({ heute = berlinTag(), merken = false, nurFaellige = true } = {}) {
  const snaps = await ladeSnapshots();
  const neueBeob = [];
  const out = [];
  for (const { job, projekt, kunde, snap, kundenErinnerungen } of snaps) {
    if (snap.liveFensterAus) continue;
    let liveSeit = snap.liveSeit;
    if (liveSeit === '__neu__') {
      liveSeit = new Date().toISOString();
      neueBeob.push({ job_id: job.id, stufe: 'live_ohne_kampagne', erstmals_am: liveSeit });
    }
    const st = bestimmeStufe({ ...snap, liveSeit });
    if (!st) continue;
    const pausiert = !!(job.liegen_pause_bis && job.liegen_pause_bis >= heute);
    const werktage = werktageMitPause(st.seit, job.liegen_pause_bis, heute);
    const ebene = pausiert ? null : ebeneFuer(st.stufe, werktage);
    if (nurFaellige && !ebene) continue;
    out.push({
      job_id: job.id, kunde_id: job.kunde_id, projekt_id: projekt.id,
      kunde: kunde.firmenname, kunde_email: kunde.email, stelle: job.stelle,
      stufe: st.stufe, stufe_kurz: STUFEN[st.stufe].kurz, stufe_label: STUFEN[st.stufe].label,
      seit: st.seit, werktage, ebene, pausiert,
      pause_bis: job.liegen_pause_bis || null, pause_grund: job.liegen_pause_grund || null,
      verantwortlich: projekt.verantwortlich || null,
      projekt_status: projekt.status,
      link: linkFuer(job, st.stufe),
      review_token: job.review_token || null,
      review: snap.review, kunden_erinnerungen: kundenErinnerungen,
    });
  }
  if (merken && neueBeob.length) {
    await supabase.from('talentone_liegenbleiber_beobachtung')
      .upsert(neueBeob, { onConflict: 'job_id,stufe', ignoreDuplicates: true });
  }
  const rang = { eskalation: 0, warnung: 1, kunde_erinnert: 2 };
  out.sort((a, b) => (rang[a.ebene] ?? 3) - (rang[b.ebene] ?? 3) || (b.werktage || 0) - (a.werktage || 0));
  return out;
}

/* ───────────── Mails ───────────── */

export async function ladeEmpfaenger() {
  const { data } = await supabase.from('talentone_settings').select('wert').eq('schluessel', EMPFAENGER_SETTING).maybeSingle();
  const roh = (data?.wert || EMPFAENGER_DEFAULT);
  return [...new Set(roh.split(/[;,]/).map(s => s.trim().toLowerCase()).filter(s => s.includes('@')))];
}

export function betreffFuer(item, art) {
  const basis = `Liegt seit ${item.werktage} Tagen: ${item.kunde} / ${item.stelle} / ${item.stufe_label}`;
  return art === 'eskalation' ? `${BETREFF_ESKALATION_PREFIX}${basis}` : basis;
}

async function schonGemeldet(item, art) {
  const { data } = await supabase.from('talentone_liegenbleiber_meldungen')
    .select('id').eq('job_id', item.job_id).eq('stufe', item.stufe).eq('seit', item.seit).eq('art', art).maybeSingle();
  return !!data;
}
async function protokolliere(item, art, empfaenger) {
  const { error } = await supabase.from('talentone_liegenbleiber_meldungen').insert({
    job_id: item.job_id, stufe: item.stufe, seit: item.seit, art,
    werktage: item.werktage, empfaenger: empfaenger || null,
  });
  // 23505 = schon protokolliert (paralleler Lauf) → kein Fehler.
  if (error && error.code !== '23505') throw new Error(error.message);
  return !error;
}

async function sendeIntern(item, art, empfaenger) {
  const { sendTeamAlertMail } = await import('./mail.js');
  const seitDe = new Date(item.seit).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });
  return sendTeamAlertMail({
    subject: betreffFuer(item, art),
    headline: `${art === 'eskalation' ? 'Eskalation' : 'Liegt zu lange'}: ${item.stufe_label}`,
    lead: `${item.kunde} · ${item.stelle} — seit ${seitDe}, ${item.werktage} Werktage.`
      + `${item.verantwortlich ? ` Verantwortlich: ${item.verantwortlich}.` : ''}`,
    linkUrl: item.link, linkLabel: 'Zur Stelle',
    toOverride: empfaenger,
  });
}

// Stufe b: automatische Erinnerung an den Kunden (wie der manuelle Button).
async function sendeKundenErinnerung(item) {
  if (!item.kunde_email || !item.review_token) return { ok: false, grund: 'keine Kunden-Mail/kein Review-Token' };
  // Schon manuell erinnert seit dieser Runde? Dann nicht noch einmal.
  if ((item.kunden_erinnerungen || []).some(t => t >= item.seit)) return { ok: false, grund: 'schon erinnert', schon: true };
  const [{ sendEntwurfReminder }, { getPublicBaseUrl }] = await Promise.all([import('./mail.js'), import('./branding.js')]);
  const { data: kunde } = await supabase.from('talentone_kunden').select('*').eq('id', item.kunde_id).maybeSingle();
  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', item.job_id).maybeSingle();
  const reviewUrl = `${getPublicBaseUrl(kunde?.agentur)}/review/${item.review_token}`;
  await sendEntwurfReminder({ kunde, job, to: kunde.email, ansprechpartner: kunde?.ansprechpartner, reviewUrl, agentur: kunde?.agentur });
  await supabase.from('talentone_versand').insert({
    job_id: item.job_id, empfaenger: kunde.email,
    betreff: 'Kurze Erinnerung: deine Entwürfe warten auf Freigabe',
    gesendet_von: 'liegenbleiber-waechter', typ: 'entwurf_reminder',
    inhalte: { automatisch: true, review_url: reviewUrl },
  });
  return { ok: true };
}

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Erstlauf: Altbestand (alles, was heute schon liegt) still als gemeldet
 * protokollieren — Warnung, Eskalation, Kunden-Erinnerung —, damit nur neue
 * Fälle Mails auslösen. Dazu EINE Sammelmail mit der Tabelle.
 */
async function erstlauf(items, empfaenger, { trocken }) {
  if (trocken) return { erstlauf: true, altbestand: items.length };
  for (const it of items) {
    const zeilen = ['warnung', 'eskalation', 'kunden_erinnerung'].map(art => ({
      job_id: it.job_id, stufe: it.stufe, seit: it.seit, art, werktage: it.werktage, empfaenger: 'altbestand',
    }));
    const { error } = await supabase.from('talentone_liegenbleiber_meldungen')
      .upsert(zeilen, { onConflict: 'job_id,stufe,seit,art', ignoreDuplicates: true });
    if (error) throw new Error(`Altbestand: ${error.message}`);
  }
  const td = 'padding:4px 6px;border-bottom:1px solid #ececea;font-size:12px;vertical-align:top;';
  const extraHtml = `<table style="width:100%;border-collapse:collapse;">
    <tr style="text-align:left;color:#5a5955;font-size:11px;"><th style="${td}">Kunde</th><th style="${td}">Stelle</th><th style="${td}">Stufe</th><th style="${td}text-align:right;">Tage</th><th style="${td}">Verantw.</th></tr>
    ${items.map(it => `<tr><td style="${td}font-weight:600;">${esc(it.kunde)}</td><td style="${td}"><a href="${esc(it.link)}">${esc(it.stelle)}</a></td>`
      + `<td style="${td}">${it.ebene === 'eskalation' ? '<b style="color:#b42318;">Eskalation</b> · ' : ''}${esc(it.stufe_label)}</td>`
      + `<td style="${td}text-align:right;font-weight:700;">${it.werktage}</td><td style="${td}">${esc(it.verantwortlich || '—')}</td></tr>`).join('')}
  </table>`;
  const extraText = items.map(it => `- ${it.kunde} / ${it.stelle} / ${it.stufe_label}: ${it.werktage} Werktage${it.ebene === 'eskalation' ? ' (Eskalation)' : ''}`).join('\n');
  const { sendTeamAlertMail } = await import('./mail.js');
  await sendTeamAlertMail({
    subject: `Liegenbleiber-Wächter aktiv, Altbestand: ${items.length} Stellen`,
    headline: `Liegenbleiber-Wächter aktiv — Altbestand: ${items.length} Stellen`,
    lead: 'Diese Stellen liegen heute schon zu lange. Sie stehen ab jetzt in der Kachel „Liegt zu lange" auf der Heute-Seite, lösen aber keine Einzel-Mails aus. Mails kommen ab morgen nur für neue Fälle. Erledigen, pausieren („Warten auf Kunde") oder abbrechen räumt sie aus der Kachel.',
    extraHtml, extraText,
    linkUrl: `${INSIDE_BASE}/heute`, linkLabel: 'Zur Heute-Seite',
    toOverride: empfaenger,
  });
  await supabase.from('talentone_settings').upsert({ schluessel: ERSTLAUF_SETTING, wert: new Date().toISOString(), updated_by: 'liegenbleiber-waechter' }, { onConflict: 'schluessel' });
  return { erstlauf: true, altbestand: items.length };
}

/**
 * Ein Lauf. `trocken=true` versendet nichts und schreibt nichts (Bericht).
 * Liefert je Stelle, was passiert ist bzw. passieren würde.
 */
export async function runLiegenbleiber({ trocken = false, jetzt = new Date() } = {}) {
  const heute = berlinTag(jetzt);
  const items = await berechneLiegenbleiber({ heute, merken: !trocken, nurFaellige: true });
  // Keine Mails am Wochenende (und an bundesweiten Feiertagen).
  const wochenende = !istWerktag(heute);
  const empfaenger = await ladeEmpfaenger();
  const aktionen = [];

  const { data: erst } = await supabase.from('talentone_settings').select('wert').eq('schluessel', ERSTLAUF_SETTING).maybeSingle();
  if (!erst?.wert) {
    // Erstlauf nur an Werktagen (Sammelmail); bis dahin bleibt alles still.
    if (wochenende && !trocken) return { heute, wochenende, empfaenger, liste: items.map(kurz), aktionen, erstlauf: 'verschoben' };
    const r = await erstlauf(items, empfaenger, { trocken });
    return { heute, wochenende, empfaenger, liste: items.map(kurz), aktionen, ...r };
  }

  for (const it of items) {
    const r = STUFEN[it.stufe];
    const geplant = [];
    if (r.kunde != null && it.werktage >= r.kunde && it.werktage <= KUNDE_ERINNERUNG_MAX_WERKTAGE) geplant.push('kunden_erinnerung');
    if (r.warnung != null && it.werktage >= r.warnung && !(r.eskalation != null && it.werktage >= r.eskalation)) geplant.push('warnung');
    if (r.eskalation != null && it.werktage >= r.eskalation) geplant.push('eskalation');

    for (const art of geplant) {
      const gemeldet = await schonGemeldet(it, art);
      if (gemeldet) continue;
      // Altbestand Stufe b: der alte 7-Tage-Team-Alert lief schon → als Eskalation zählen.
      if (art === 'eskalation' && it.stufe === 'review_ohne_reaktion' && it.review?.reminder_intern_gesendet_at) {
        if (!trocken) await protokolliere(it, art, 'alt:entwurfs-reminder');
        aktionen.push({ ...kurz(it), art, ergebnis: 'schon über alten Reminder gemeldet' });
        continue;
      }
      if (art === 'kunden_erinnerung' && feiertagssperre(jetzt)) { aktionen.push({ ...kurz(it), art, ergebnis: 'Feiertagssperre, nicht gesendet' }); continue; }
      if (trocken) { aktionen.push({ ...kurz(it), art, ergebnis: 'würde senden' }); continue; }
      if (wochenende) { aktionen.push({ ...kurz(it), art, ergebnis: 'Wochenende, verschoben' }); continue; }
      try {
        if (art === 'kunden_erinnerung') {
          const res = await sendeKundenErinnerung(it);
          if (!res.ok && !res.schon) { aktionen.push({ ...kurz(it), art, ergebnis: `übersprungen: ${res.grund}` }); continue; }
          await protokolliere(it, art, res.schon ? 'manuell' : it.kunde_email);
          aktionen.push({ ...kurz(it), art, ergebnis: res.schon ? 'schon manuell erinnert' : 'gesendet' });
        } else {
          // Erst protokollieren (Unique schützt vor Doppelversand), dann senden.
          const neu = await protokolliere(it, art, empfaenger.join(', '));
          if (!neu) continue;
          await sendeIntern(it, art, empfaenger);
          if (art === 'eskalation' && it.stufe === 'review_ohne_reaktion' && it.review?.id) {
            await supabase.from('talentone_reviews').update({ reminder_intern_gesendet_at: new Date().toISOString() }).eq('id', it.review.id);
          }
          aktionen.push({ ...kurz(it), art, ergebnis: 'gesendet' });
        }
      } catch (e) {
        console.warn(`[liegenbleiber] ${it.job_id.slice(0, 8)} ${art}:`, e.message);
        aktionen.push({ ...kurz(it), art, ergebnis: `Fehler: ${e.message}` });
      }
    }
  }
  return { heute, wochenende, empfaenger, liste: items.map(kurz), aktionen };
}

function kurz(it) {
  return {
    kunde: it.kunde, stelle: it.stelle, stufe: it.stufe_kurz, stufe_label: it.stufe_label,
    werktage: it.werktage, ebene: it.ebene, seit: it.seit, verantwortlich: it.verantwortlich,
    projekt_status: it.projekt_status, link: it.link, job_id: it.job_id,
  };
}

/* ───────────── Scheduler ───────────── */

let _letzterLaufTag = null;
export function startLiegenbleiberScheduler() {
  const check = () => {
    const jetzt = new Date();
    const stunde = berlinZeit(jetzt).stunde;
    const tag = berlinTag(jetzt);
    if (stunde < LAUF_STUNDE || _letzterLaufTag === tag) return;
    _letzterLaufTag = tag;
    protokolliereLauf('liegenbleiber', async () => {
      const r = await runLiegenbleiber();
      console.log(`[liegenbleiber] ${r.liste.length} liegen, ${r.aktionen.filter(a => a.ergebnis === 'gesendet').length} Mails`);
      return r;
    });
  };
  setTimeout(() => { check(); setInterval(check, 15 * 60 * 1000); }, 240 * 1000);
  console.log(`[liegenbleiber] Scheduler aktiv (täglich ab ${LAUF_STUNDE}:00 Berlin).`);
}

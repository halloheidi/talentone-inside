// Taeglicher Bewerbungs-Report um 07:00 Berlin.
// - Live-Projekte + Projekte mit Bewerbungseingang der letzten 24h
// - HTML-Tabelle sortiert: neue Bewerbungen zuerst, danach Live-Kunden mit 0
// - ⚠️ Warnung wenn Live-Projekt seit 2+ Tagen keine Bewerbungen bekommt
// - Zeile „Zeitpläne: n von m gelaufen" mit den ausgefallenen Läufen
// - Geht IMMER raus, auch wenn nichts los ist: Fehlt die Mail, stimmt etwas nicht.

import { supabase } from './supabase.js';
import { starteLauf } from './zeitplan.js';
import { ladeZeitplanUebersicht, renderZeitplanZeile } from './zeitplan-uebersicht.js';
import { getNotificationRecipients } from './mail.js';
import { metaMetrikenBatch, garantieStatus } from './meta-metriken.js';
import { pixelWaechter, pixelOhneBewerbungWaechter } from './meta-tracking.js';

const RESEND_API = 'https://api.resend.com/emails';
const INSIDE_BASE = process.env.INSIDE_BASE_URL || 'https://inside.talent-one.de';
const AGENTUR_BASE = { talentone: 'https://recruiting.talent-one.de', nowagwirth: 'https://recruiting.nowagwirth.com' };

let running = false;
let lastRunAt = null;
let lastResult = null;

function escape(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Datenbankfehler nicht als „keine Daten" durchwinken: Der Lauf soll scheitern und auffallen.
async function daten(abfrage) {
  const { data, error } = await abfrage;
  if (error) throw new Error(`Datenbank: ${error.message}`);
  return data || [];
}

async function collectRows() {
  const seit24h  = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const seit48h  = new Date(Date.now() - 48 * 3600 * 1000).toISOString();

  // Live-Projekte
  const liveProjekte = await daten(supabase.from('talentone_projekte')
    .select('id, kunde_id, projekt, status, start_phase1, live_termin')
    .eq('status', 'live'));

  const liveKundeIds = new Set(liveProjekte.map(p => p.kunde_id).filter(Boolean));

  // Bewerbungen der letzten 24h -> welche Jobs betrifft es?
  const neueB = await daten(supabase.from('talentone_bewerbungen')
    .select('id, job_id, quelle, ko_kriterium, created_at')
    .gte('created_at', seit24h));
  const jobsMitNeuen = new Set(neueB.map(b => b.job_id));

  // Von diesen Jobs die kunde_ids sammeln
  let bewerbungsKundeIds = new Set();
  if (jobsMitNeuen.size) {
    const jobs = await daten(supabase.from('talentone_jobs')
      .select('id, kunde_id').in('id', Array.from(jobsMitNeuen)));
    for (const j of jobs) bewerbungsKundeIds.add(j.kunde_id);
  }

  const kundeIds = Array.from(new Set([...liveKundeIds, ...bewerbungsKundeIds]));
  if (!kundeIds.length) return { rows: [], neu24hTotal: 0 };

  const kunden = await daten(supabase.from('talentone_kunden')
    .select('id, firmenname, agentur').in('id', kundeIds));
  const kundeById = Object.fromEntries(kunden.map(k => [k.id, k]));

  const jobs = await daten(supabase.from('talentone_jobs')
    .select('id, kunde_id, stelle, bewerbungen_token').in('kunde_id', kundeIds));

  const rows = [];
  let neu24hTotal = 0;

  for (const kId of kundeIds) {
    const kunde = kundeById[kId];
    if (!kunde) continue;
    const kJobs = jobs.filter(j => j.kunde_id === kId);
    if (!kJobs.length) continue;
    const jobIds = kJobs.map(j => j.id);
    const projekt = liveProjekte.find(p => p.kunde_id === kId);

    // Zaehlungen
    const bAll = await daten(supabase.from('talentone_bewerbungen')
      .select('id, job_id, quelle, ko_kriterium, created_at').in('job_id', jobIds));
    const gesamt = bAll.length;
    const neu24h = bAll.filter(b => b.created_at >= seit24h).length;
    const qualifiziert = bAll.filter(b => !b.ko_kriterium).length;
    const quellen = {};
    for (const b of bAll) quellen[b.quelle || 'unbekannt'] = (quellen[b.quelle || 'unbekannt'] || 0) + 1;
    const letzteBewerbung = bAll.reduce((max, b) => (b.created_at > max ? b.created_at : max), '');

    const seit48hNichts = !bAll.some(b => b.created_at >= seit48h);
    const warnung = !!projekt && seit48hNichts;

    let tagX = null;
    if (projekt) {
      const start = projekt.start_phase1 || projekt.live_termin;
      if (start) tagX = Math.floor((Date.now() - new Date(start).getTime()) / 86400000);
    }

    neu24hTotal += neu24h;

    for (const j of kJobs) {
      const jNeu24h = bAll.filter(b => b.job_id === j.id && b.created_at >= seit24h).length;
      const jGesamt = bAll.filter(b => b.job_id === j.id).length;
      const jQual = bAll.filter(b => b.job_id === j.id && !b.ko_kriterium).length;
      if (!projekt && jGesamt === 0) continue; // kein Live-Projekt UND keine Bewerbungen
      const link = j.bewerbungen_token
        ? `${AGENTUR_BASE[kunde.agentur] || AGENTUR_BASE.talentone}/bewerbungen/${j.bewerbungen_token}`
        : `${INSIDE_BASE}/kunden/${kunde.id}/jobs/${j.id}/export`;
      rows.push({
        kunde: kunde.firmenname,
        stelle: j.stelle || '—',
        neu24h: jNeu24h,
        gesamt: jGesamt,
        qualifiziert: jQual,
        quellen: Object.entries(quellen).map(([q, n]) => `${q}: ${n}`).join(', '),
        istLive: !!projekt,
        tagX,
        warnung,
        letzteBewerbung,
        link,
      });
    }
  }

  // Sortierung: neu24h desc, dann warnung, dann kunde/stelle
  rows.sort((a, b) => {
    if (b.neu24h !== a.neu24h) return b.neu24h - a.neu24h;
    if (b.warnung !== a.warnung) return b.warnung ? 1 : -1;
    return (a.kunde || '').localeCompare(b.kunde || '');
  });

  return { rows, neu24hTotal };
}

// Kunden-Feedback-Änderungen der letzten 24h, gruppiert je Kunde mit Status-Aufschlüsselung.
// Quelle: talentone_bewerber_kundenfeedback.updated_at (vom Kunden im Portal gepflegt).
const FEEDBACK_LABEL = { neu: 'Neu', interessant: 'Interessant', vorstellungsgespraech: 'Gespräch', eingestellt: 'Eingestellt', ungeeignet: 'ungeeignet', absage: 'Absage', absage_nach_vg: 'Absage nach Vorstellung', abgesagt: 'Absage' };
async function collectKundenFeedbackAenderungen() {
  const seit24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data: fb = [] } = await supabase.from('talentone_bewerber_kundenfeedback')
    .select('bewerbung_id, status, vorstellungsgespraech_am, updated_at').gte('updated_at', seit24h);
  if (!fb.length) return [];
  const bewIds = [...new Set(fb.map(f => f.bewerbung_id))];
  const { data: bews = [] } = await supabase.from('talentone_bewerbungen').select('id, job_id').in('id', bewIds);
  const jobVonBew = Object.fromEntries(bews.map(b => [b.id, b.job_id]));
  const jobIds = [...new Set(bews.map(b => b.job_id).filter(Boolean))];
  const { data: jobs = [] } = jobIds.length ? await supabase.from('talentone_jobs').select('id, stelle, kunde_id').in('id', jobIds) : { data: [] };
  const jobById = Object.fromEntries(jobs.map(j => [j.id, j]));
  const kundeIds = [...new Set(jobs.map(j => j.kunde_id).filter(Boolean))];
  const { data: kunden = [] } = kundeIds.length ? await supabase.from('talentone_kunden').select('id, firmenname').in('id', kundeIds) : { data: [] };
  const kundeById = Object.fromEntries(kunden.map(k => [k.id, k]));

  const gruppen = {}; // kunde_id → { kunde, link, counts: {status:n}, total }
  for (const f of fb) {
    const job = jobById[jobVonBew[f.bewerbung_id]]; if (!job) continue;
    const kunde = kundeById[job.kunde_id]; if (!kunde) continue;
    const g = gruppen[kunde.id] ||= { kunde: kunde.firmenname, link: `${INSIDE_BASE}/kunden/${kunde.id}/jobs/${job.id}/funnel#bewerbungen`, counts: {}, total: 0 };
    const st = f.status || 'neu';
    g.counts[st] = (g.counts[st] || 0) + 1;
    g.total++;
  }
  // „Eingestellt" und „Gespräch" nach vorne sortieren, dann nach Menge.
  const prio = { eingestellt: 0, vorstellungsgespraech: 1 };
  return Object.values(gruppen).map(g => ({
    ...g,
    breakdown: Object.entries(g.counts)
      .sort((a, b) => (prio[a[0]] ?? 2) - (prio[b[0]] ?? 2) || b[1] - a[1])
      .map(([st, n]) => `${n}× ${FEEDBACK_LABEL[st] || st}`).join(' · '),
  })).sort((a, b) => b.total - a.total);
}

function renderFeedbackSektion(gruppen) {
  if (!gruppen.length) return '';
  const rows = gruppen.map(g => {
    const hervor = g.counts.eingestellt || g.counts.vorstellungsgespraech;
    return `<tr style="border-bottom:1px solid #ececea;${hervor ? 'background:#f0fdf4;' : ''}">
      <td style="padding:8px 10px;font-size:13px;font-weight:600;">${escape(g.kunde)}</td>
      <td style="padding:8px 10px;font-size:13px;color:#0a0a0a;">${escape(g.breakdown)}</td>
      <td style="padding:8px 10px;font-size:11px;text-align:right;"><a href="${escape(g.link)}" style="color:#3b82f6;text-decoration:none;">Öffnen →</a></td>
    </tr>`;
  }).join('');
  return `<h2 style="margin:22px 0 6px;font-size:16px;color:#0a0a0a;">👥 Kunden-Feedback (letzte 24h)</h2>
    <table style="width:100%;border-collapse:collapse;"><thead><tr style="background:#fafaf8;border-bottom:2px solid #ececea;">
      <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#5a5955;">Kunde</th>
      <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#5a5955;">Bewertungen</th>
      <th style="padding:8px 10px;text-align:right;font-size:11px;text-transform:uppercase;color:#5a5955;">Liste</th>
    </tr></thead><tbody>${rows}</tbody></table>`;
}

// Budget-Wächter (≥80%/100% des Monatsbudgets) + Garantie-Hinweise (Fenster endet in
// ≤14 aktiven Lauftagen). Beides über LIVE-Projekte; Projekte ohne Budget/ohne Meta bleiben stumm.
async function collectMetaWarnungen() {
  const { data: live = [] } = await supabase.from('talentone_projekte')
    .select('id, kunde, kunde_id, projekt, status, monatsbudget_euro, garantie, garantie_details, phase1_einstellungen, phase2_einstellungen')
    .eq('status', 'live');
  if (!live.length) return { budgetWarnungen: [], garantieHinweise: [] };

  // Kundennamen (projekt.kunde ist teils leer).
  const kundeIds = [...new Set(live.map(p => p.kunde_id).filter(Boolean))];
  const { data: kunden = [] } = kundeIds.length
    ? await supabase.from('talentone_kunden').select('id, firmenname').in('id', kundeIds) : { data: [] };
  const kundeName = Object.fromEntries(kunden.map(k => [k.id, k.firmenname]));

  const metaMap = await metaMetrikenBatch(live.map(p => p.id));
  const budgetWarnungen = [], garantieHinweise = [];
  for (const p of live) {
    const m = metaMap.get(p.id) || null;
    const kunde = kundeName[p.kunde_id] || p.kunde || 'Unbekannt';
    // Budget: nur wenn Budget gesetzt UND Auslastung ≥ 80 %.
    if (m && m.budget && m.budget_prozent != null && m.budget_prozent >= 80) {
      budgetWarnungen.push({ kunde, projekt: p.projekt || '—', spend: m.spend_monat, budget: m.budget, prozent: m.budget_prozent });
    }
    // Garantie: Fenster endet in ≤14 aktiven Lauftagen (nur mit bekannter Phase).
    const gs = garantieStatus(p, m?.aktive_lauftage ?? null);
    if (gs.hat && gs.laeuft_aus) {
      garantieHinweise.push({ kunde, projekt: p.projekt || '—', text: gs.text, rest: gs.rest_tage, phase1: gs.phase1, phase2: gs.phase2 });
    }
  }
  budgetWarnungen.sort((a, b) => b.prozent - a.prozent);
  garantieHinweise.sort((a, b) => (a.rest ?? 99) - (b.rest ?? 99));

  // A2: Meta-Verbindungs-Wächter — live ohne (aktive) Zuordnung bzw. ohne frische Insights.
  const verbindungsWarnungen = { keineVerbindung: [], objektPausiert: [], keineInsights: [] };
  try {
    const { metaVerbindungBatch } = await import('./meta-verbindung.js');
    const vMap = await metaVerbindungBatch(live.map(p => p.id));
    for (const p of live) {
      const v = vMap.get(p.id);
      if (!v || v.relevant === false) continue;   // Nicht-Recruiting (Website/Neukunden) nie flaggen
      const eintrag = { kunde: kundeName[p.kunde_id] || p.kunde || 'Unbekannt', projekt: p.projekt || '—' };
      if (!v.verbunden) verbindungsWarnungen.keineVerbindung.push(eintrag);
      else if (!v.aktiv) verbindungsWarnungen.objektPausiert.push(eintrag);
      else if (!v.insights_frisch) verbindungsWarnungen.keineInsights.push({ ...eintrag, tage: v.insights_alter_tage });
    }
    verbindungsWarnungen.keineInsights.sort((a, b) => (b.tage ?? 0) - (a.tage ?? 0));
  } catch (e) { console.warn('[daily-bewerbungs-report] meta-verbindung:', e.message); }

  const ueberfaelligMeldungen = await collectUeberfaellig();

  // Pixel-Wächter (7 Tage, action-basiert):
  //  Stufe 1 „Pixel feuert nicht"           — aktive Kampagne, Spend > 0, keine fb_pixel_*-Action.
  //  Stufe 2 „Pixel feuert, keine Bewerbung" — fb_pixel_* vorhanden, keine fb_pixel_custom, Spend > 50 €.
  let pixelFeuertNicht = [], pixelOhneBewerbung = [];
  try { pixelFeuertNicht = await pixelWaechter(7); }
  catch (e) { console.warn('[daily-bewerbungs-report] pixel-waechter:', e.message); }
  try { pixelOhneBewerbung = await pixelOhneBewerbungWaechter(7); }
  catch (e) { console.warn('[daily-bewerbungs-report] pixel-ohne-bewerbung:', e.message); }

  return { budgetWarnungen, garantieHinweise, ueberfaelligMeldungen, verbindungsWarnungen, pixelFeuertNicht, pixelOhneBewerbung };
}

// Überfällige Projekte: geplanter Livegang liegt in der Vergangenheit, aber es gibt keinen
// echten Start (weder Meta-Spend noch start_phase1). Meldung EINMAL bei Eintritt, danach
// WÖCHENTLICH (Dedup über ueberfaellig_gemeldet_am). Geht ein Projekt live, wird die Marke
// zurückgesetzt (späteres erneutes Überfälligwerden alarmiert wieder).
async function collectUeberfaellig() {
  const heute = new Date().toISOString().slice(0, 10);
  const vor7 = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const { data: kand = [] } = await supabase.from('talentone_projekte')
    .select('id, kunde, kunde_id, projekt, status, geplanter_livegang, start_phase1, ueberfaellig_gemeldet_am')
    .not('geplanter_livegang', 'is', null)
    .lt('geplanter_livegang', heute);
  const aktiv = kand.filter(p => !/beend|abgeschloss|storn|verloren|abgesagt/i.test(p.status || ''));
  if (!aktiv.length) return [];

  const metaMap = await metaMetrikenBatch(aktiv.map(p => p.id));
  const kundeIds = [...new Set(aktiv.map(p => p.kunde_id).filter(Boolean))];
  const { data: kunden = [] } = kundeIds.length
    ? await supabase.from('talentone_kunden').select('id, firmenname').in('id', kundeIds) : { data: [] };
  const kundeName = Object.fromEntries(kunden.map(k => [k.id, k.firmenname]));

  const meldungen = [];
  for (const p of aktiv) {
    const ist = metaMap.get(p.id)?.ist_livegang || p.start_phase1 || null;
    if (ist) {
      // Doch gestartet → Marke zurücksetzen, falls gesetzt.
      if (p.ueberfaellig_gemeldet_am) await supabase.from('talentone_projekte').update({ ueberfaellig_gemeldet_am: null }).eq('id', p.id);
      continue;
    }
    const tage = Math.round((Date.parse(heute) - Date.parse(p.geplanter_livegang)) / 86400000);
    const faellig = !p.ueberfaellig_gemeldet_am || String(p.ueberfaellig_gemeldet_am).slice(0, 10) <= vor7;
    if (faellig) {
      await supabase.from('talentone_projekte').update({ ueberfaellig_gemeldet_am: heute }).eq('id', p.id);
      meldungen.push({ kunde: kundeName[p.kunde_id] || p.kunde || 'Unbekannt', projekt: p.projekt || '—', geplant: p.geplanter_livegang, tage });
    }
  }
  meldungen.sort((a, b) => b.tage - a.tage);
  return meldungen;
}

function renderMetaSektionen({ budgetWarnungen, garantieHinweise, ueberfaelligMeldungen = [], verbindungsWarnungen = { keineVerbindung: [], objektPausiert: [], keineInsights: [] }, pixelFeuertNicht = [], pixelOhneBewerbung = [] }) {
  let html = '';
  if (pixelFeuertNicht.length) {
    const rows = pixelFeuertNicht.map(z => `<tr style="border-bottom:1px solid #ececea;">
        <td style="padding:8px 10px;font-size:13px;font-weight:600;">${escape(z.firmenname)}</td>
        <td style="padding:8px 10px;font-size:12px;color:#5a5955;">${escape(z.stelle)}</td>
        <td style="padding:8px 10px;font-size:13px;text-align:right;color:#b91c1c;font-weight:700;">${Number(z.spend).toFixed(2)} € Spend · 0 Pixel-Events</td>
      </tr>`).join('');
    html += `<h2 style="margin:22px 0 6px;font-size:16px;color:#b91c1c;">🎯 Pixel feuert nicht (aktive Kampagne mit Spend, keine fb_pixel_*-Action, letzte 7 Tage)</h2>
      <table style="width:100%;border-collapse:collapse;"><thead><tr style="background:#fdecea;border-bottom:2px solid #ececea;">
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#8a1c1c;">Kunde</th>
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#8a1c1c;">Stelle</th>
        <th style="padding:8px 10px;text-align:right;font-size:11px;text-transform:uppercase;color:#8a1c1c;">Befund</th>
      </tr></thead><tbody>${rows}</tbody></table>`;
  }
  if (pixelOhneBewerbung.length) {
    const rows = pixelOhneBewerbung.map(z => `<tr style="border-bottom:1px solid #ececea;">
        <td style="padding:8px 10px;font-size:13px;font-weight:600;">${escape(z.firmenname)}</td>
        <td style="padding:8px 10px;font-size:12px;color:#5a5955;">${escape(z.stelle)}</td>
        <td style="padding:8px 10px;font-size:13px;text-align:right;color:#b26b00;font-weight:700;">${Number(z.spend).toFixed(2)} € Spend · Pixel feuert, keine Bewerbungs-Conversion</td>
      </tr>`).join('');
    html += `<h2 style="margin:22px 0 6px;font-size:16px;color:#b26b00;">🎯 Pixel feuert, aber keine Bewerbung (fb_pixel_* ohne fb_pixel_custom, Spend > 50 €, letzte 7 Tage)</h2>
      <table style="width:100%;border-collapse:collapse;"><thead><tr style="background:#fff4e5;border-bottom:2px solid #ececea;">
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#8a4b00;">Kunde</th>
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#8a4b00;">Stelle</th>
        <th style="padding:8px 10px;text-align:right;font-size:11px;text-transform:uppercase;color:#8a4b00;">Befund</th>
      </tr></thead><tbody>${rows}</tbody></table>`;
  }
  const vw = verbindungsWarnungen || { keineVerbindung: [], objektPausiert: [], keineInsights: [] };
  const verbRows = [
    ...vw.keineVerbindung.map(e => ({ ...e, text: 'Keine Meta-Verbindung — Laufzeit wird nicht gezählt', farbe: '#b91c1c' })),
    ...vw.objektPausiert.map(e => ({ ...e, text: 'Zugeordnete Kampagne/Anzeigengruppe nicht aktiv', farbe: '#b91c1c' })),
    ...vw.keineInsights.map(e => ({ ...e, text: `Zuordnung vorhanden, aber keine Insights seit ${e.tage ?? '?'} Tagen`, farbe: '#b26b00' })),
  ];
  if (verbRows.length) {
    const rows = verbRows.map(e => `<tr style="border-bottom:1px solid #ececea;">
        <td style="padding:8px 10px;font-size:13px;font-weight:600;">${escape(e.kunde)}</td>
        <td style="padding:8px 10px;font-size:12px;color:#5a5955;">${escape(e.projekt)}</td>
        <td style="padding:8px 10px;font-size:13px;text-align:right;color:${e.farbe};font-weight:700;">${escape(e.text)}</td>
      </tr>`).join('');
    html += `<h2 style="margin:22px 0 6px;font-size:16px;color:#b91c1c;">🔌 Meta-Verbindung prüfen (Live-Projekte)</h2>
      <table style="width:100%;border-collapse:collapse;"><thead><tr style="background:#fdecea;border-bottom:2px solid #ececea;">
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#8a1c1c;">Kunde</th>
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#8a1c1c;">Projekt</th>
        <th style="padding:8px 10px;text-align:right;font-size:11px;text-transform:uppercase;color:#8a1c1c;">Befund</th>
      </tr></thead><tbody>${rows}</tbody></table>`;
  }
  if (ueberfaelligMeldungen.length) {
    const rows = ueberfaelligMeldungen.map(u => `<tr style="border-bottom:1px solid #ececea;">
        <td style="padding:8px 10px;font-size:13px;font-weight:600;">${escape(u.kunde)}</td>
        <td style="padding:8px 10px;font-size:12px;color:#5a5955;">${escape(u.projekt)}</td>
        <td style="padding:8px 10px;font-size:12px;color:#5a5955;">geplant ${escape(String(u.geplant))}</td>
        <td style="padding:8px 10px;font-size:13px;text-align:right;color:#b91c1c;font-weight:700;">⏰ überfällig seit ${u.tage} Tagen</td>
      </tr>`).join('');
    html += `<h2 style="margin:22px 0 6px;font-size:16px;color:#b91c1c;">⏰ Überfällige Livegänge (kein Start trotz Plan-Datum)</h2>
      <table style="width:100%;border-collapse:collapse;"><thead><tr style="background:#fdecea;border-bottom:2px solid #ececea;">
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#8a1c1c;">Kunde</th>
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#8a1c1c;">Projekt</th>
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#8a1c1c;">Geplant</th>
        <th style="padding:8px 10px;text-align:right;font-size:11px;text-transform:uppercase;color:#8a1c1c;">Status</th>
      </tr></thead><tbody>${rows}</tbody></table>`;
  }
  if (budgetWarnungen.length) {
    const rows = budgetWarnungen.map(b => {
      const farbe = b.prozent >= 100 ? '#b91c1c' : '#b26b00';
      return `<tr style="border-bottom:1px solid #ececea;">
        <td style="padding:8px 10px;font-size:13px;font-weight:600;">${escape(b.kunde)}</td>
        <td style="padding:8px 10px;font-size:12px;color:#5a5955;">${escape(b.projekt)}</td>
        <td style="padding:8px 10px;font-size:13px;text-align:right;color:${farbe};font-weight:700;">${b.prozent}%</td>
        <td style="padding:8px 10px;font-size:12px;color:#5a5955;text-align:right;">${b.spend.toFixed(2)} € / ${Number(b.budget).toFixed(2)} €</td>
      </tr>`;
    }).join('');
    html += `<h2 style="margin:22px 0 6px;font-size:16px;color:#0a0a0a;">💸 Budget-Warnungen (Monat)</h2>
      <table style="width:100%;border-collapse:collapse;"><thead><tr style="background:#fafaf8;border-bottom:2px solid #ececea;">
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#5a5955;">Kunde</th>
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#5a5955;">Projekt</th>
        <th style="padding:8px 10px;text-align:right;font-size:11px;text-transform:uppercase;color:#5a5955;">Auslastung</th>
        <th style="padding:8px 10px;text-align:right;font-size:11px;text-transform:uppercase;color:#5a5955;">Spend / Budget</th>
      </tr></thead><tbody>${rows}</tbody></table>`;
  }
  if (garantieHinweise.length) {
    const rows = garantieHinweise.map(g => `<tr style="border-bottom:1px solid #ececea;">
        <td style="padding:8px 10px;font-size:13px;font-weight:600;">${escape(g.kunde)}</td>
        <td style="padding:8px 10px;font-size:12px;color:#5a5955;">${escape(g.projekt)}</td>
        <td style="padding:8px 10px;font-size:12px;color:#5a5955;">${escape(g.text)}</td>
        <td style="padding:8px 10px;font-size:13px;text-align:right;color:#b26b00;font-weight:700;">${g.rest} akt. Lauftage</td>
        <td style="padding:8px 10px;font-size:11px;color:#5a5955;">P1: ${escape(g.phase1 || '—')} · P2: ${escape(g.phase2 || '—')}</td>
      </tr>`).join('');
    html += `<h2 style="margin:22px 0 6px;font-size:16px;color:#0a0a0a;">🛡️ Garantie läuft aus — Einstellungen erfasst?</h2>
      <table style="width:100%;border-collapse:collapse;"><thead><tr style="background:#fafaf8;border-bottom:2px solid #ececea;">
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#5a5955;">Kunde</th>
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#5a5955;">Projekt</th>
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#5a5955;">Garantie</th>
        <th style="padding:8px 10px;text-align:right;font-size:11px;text-transform:uppercase;color:#5a5955;">Rest</th>
        <th style="padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;color:#5a5955;">Einstellungen</th>
      </tr></thead><tbody>${rows}</tbody></table>`;
  }
  return html;
}

function renderMail({ rows, neu24hTotal, datumLabel, metaWarnungen = { budgetWarnungen: [], garantieHinweise: [], ueberfaelligMeldungen: [], verbindungsWarnungen: { keineVerbindung: [], objektPausiert: [], keineInsights: [] } }, feedbackGruppen = [], zeitplaene = null }) {
  const anyWarn = rows.some(r => r.warnung);
  const rowsHtml = rows.map(r => `
    <tr style="border-bottom:1px solid #ececea;${r.warnung ? 'background:#fef2f2;' : ''}">
      <td style="padding:8px 10px;font-size:13px;color:#0a0a0a;font-weight:600;">${escape(r.kunde)}</td>
      <td style="padding:8px 10px;font-size:12px;color:#5a5955;">${escape(r.stelle)}</td>
      <td style="padding:8px 10px;font-size:13px;text-align:center;color:${r.neu24h > 0 ? '#166534' : (r.warnung ? '#b91c1c' : '#9a9994')};font-weight:700;">
        ${r.warnung ? '⚠️ ' : ''}${r.neu24h}
      </td>
      <td style="padding:8px 10px;font-size:13px;text-align:center;color:#0a0a0a;">${r.gesamt}</td>
      <td style="padding:8px 10px;font-size:13px;text-align:center;color:#0a0a0a;">${r.qualifiziert}</td>
      <td style="padding:8px 10px;font-size:11px;color:#5a5955;">${escape(r.quellen || '—')}</td>
      <td style="padding:8px 10px;font-size:11px;color:${r.istLive ? '#166534' : '#5a5955'};">
        ${r.istLive ? `🟢 Live${r.tagX != null ? ` · Tag ${r.tagX}/30` : ''}` : '—'}
      </td>
      <td style="padding:8px 10px;font-size:11px;text-align:right;">
        <a href="${escape(r.link)}" style="color:#3b82f6;text-decoration:none;">Öffnen →</a>
      </td>
    </tr>`).join('');

  return `<!doctype html><html><body style="margin:0;padding:20px;background:#f7f6f2;font-family:-apple-system,BlinkMacSystemFont,sans-serif;">
    <div style="max-width:900px;margin:0 auto;background:#fff;border-radius:12px;padding:24px;box-shadow:0 1px 3px rgba(0,0,0,0.05);">
      <h1 style="margin:0 0 4px;font-size:22px;color:#0a0a0a;">📊 Bewerbungs-Report ${escape(datumLabel)}</h1>
      <p style="margin:0 0 18px;font-size:14px;color:#5a5955;">
        <strong>${neu24hTotal}</strong> neue Bewerbung${neu24hTotal === 1 ? '' : 'en'} in den letzten 24 Stunden.
        ${anyWarn ? ' · ⚠️ Live-Projekte ohne Eingang &gt;48h markiert.' : ''}
      </p>
      ${renderZeitplanZeile(zeitplaene)}
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead>
          <tr style="background:#fafaf8;border-bottom:2px solid #ececea;">
            <th style="padding:10px;text-align:left;font-size:11px;letter-spacing:0.05em;text-transform:uppercase;color:#5a5955;">Kunde</th>
            <th style="padding:10px;text-align:left;font-size:11px;letter-spacing:0.05em;text-transform:uppercase;color:#5a5955;">Stelle</th>
            <th style="padding:10px;text-align:center;font-size:11px;letter-spacing:0.05em;text-transform:uppercase;color:#5a5955;">Neu 24h</th>
            <th style="padding:10px;text-align:center;font-size:11px;letter-spacing:0.05em;text-transform:uppercase;color:#5a5955;">Gesamt</th>
            <th style="padding:10px;text-align:center;font-size:11px;letter-spacing:0.05em;text-transform:uppercase;color:#5a5955;">Qualifiz.</th>
            <th style="padding:10px;text-align:left;font-size:11px;letter-spacing:0.05em;text-transform:uppercase;color:#5a5955;">Quellen</th>
            <th style="padding:10px;text-align:left;font-size:11px;letter-spacing:0.05em;text-transform:uppercase;color:#5a5955;">Status</th>
            <th style="padding:10px;text-align:right;font-size:11px;letter-spacing:0.05em;text-transform:uppercase;color:#5a5955;">Link</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      ${renderFeedbackSektion(feedbackGruppen)}
      ${renderMetaSektionen(metaWarnungen)}
    </div>
  </body></html>`;
}

async function sendMail({ subject, html }) {
  if (!process.env.RESEND_API_KEY) return null;
  const recipients = getNotificationRecipients();
  if (!recipients.length) return null;
  const from = 'TalentOne Reports <reports@talent-one.de>';
  const res = await fetch(RESEND_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    body: JSON.stringify({ from, to: recipients, subject, html }),
  });
  if (!res.ok) {
    const body = await res.text();
    console.warn(`[daily-bewerbungs-report] Resend ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.ok;
}

export async function runDailyBewerbungsReport() {
  if (running) return { skipped: true };
  running = true;
  const t0 = Date.now();
  try {
    const { rows, neu24hTotal } = await collectRows();
    let metaWarnungen = { budgetWarnungen: [], garantieHinweise: [], ueberfaelligMeldungen: [], verbindungsWarnungen: { keineVerbindung: [], objektPausiert: [], keineInsights: [] } };
    try { metaWarnungen = await collectMetaWarnungen(); } catch (e) { console.warn('[daily-bewerbungs-report] meta-warnungen:', e.message); }
    let feedbackGruppen = [];
    try { feedbackGruppen = await collectKundenFeedbackAenderungen(); } catch (e) { console.warn('[daily-bewerbungs-report] kunden-feedback:', e.message); }
    const vw = metaWarnungen.verbindungsWarnungen || { keineVerbindung: [], objektPausiert: [], keineInsights: [] };
    const verbindungN = vw.keineVerbindung.length + vw.objektPausiert.length + vw.keineInsights.length;
    const pixelN = (metaWarnungen.pixelFeuertNicht || []).length;
    const pixelOhneN = (metaWarnungen.pixelOhneBewerbung || []).length;
    let zeitplaene;
    try { zeitplaene = await ladeZeitplanUebersicht(); } catch (e) { zeitplaene = { fehler: e.message }; }
    const zeitplanN = zeitplaene.ausgefallen?.length || 0;
    const datumLabel = new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const html = renderMail({ rows, neu24hTotal, datumLabel, metaWarnungen, feedbackGruppen, zeitplaene });
    const budgetN = metaWarnungen.budgetWarnungen.length, garantieN = metaWarnungen.garantieHinweise.length, ueberN = metaWarnungen.ueberfaelligMeldungen.length;
    const fbEinst = feedbackGruppen.reduce((s, g) => s + (g.counts.eingestellt || 0), 0);
    const subject = `📊 Bewerbungs-Report ${datumLabel}: ${neu24hTotal} neue Bewerbung${neu24hTotal === 1 ? '' : 'en'}`
      + (fbEinst ? ` · ${fbEinst} Einstellung${fbEinst === 1 ? '' : 'en'}🎉` : '')
      + (ueberN ? ` · ${ueberN} überfällig⏰` : '') + (budgetN ? ` · ${budgetN} Budget⚠️` : '') + (garantieN ? ` · ${garantieN} Garantie🛡️` : '')
      + (verbindungN ? ` · ${verbindungN} Meta🔌` : '') + (pixelN ? ` · ${pixelN} Pixel🎯` : '')
      + (zeitplaene.fehler ? ' · Zeitpläne ungeprüft⚠️' : zeitplanN ? ` · ${zeitplanN} ${zeitplanN === 1 ? 'Zeitplan' : 'Zeitpläne'} ausgefallen⚠️` : '')
      + (pixelOhneN ? ` · ${pixelOhneN} Pixel-Conv🎯` : '');
    const sent = await sendMail({ subject, html });
    lastResult = { checked: rows.length, sent: !!sent, neu24h: neu24hTotal, duration_ms: Date.now() - t0 };
    lastRunAt = new Date().toISOString();
    console.log(`[daily-bewerbungs-report] ${rows.length} Zeilen, ${neu24hTotal} neu24h — ${sent ? 'gesendet' : 'Fehler'}`);
    return lastResult;
  } finally { running = false; }
}

export function getDailyBewerbungsReportStatus() {
  return { running, last_run_at: lastRunAt, last_result: lastResult };
}

/** Scheduler: stuendlich pruefen, nur um 07:00 Berlin ausloesen. */
export function startDailyBewerbungsReportScheduler() {
  const CHECK_MS = 60 * 60 * 1000;
  const INIT_MS  = 260 * 1000;
  const check = () => starteLauf('tagesbericht', () => runDailyBewerbungsReport());
  setTimeout(() => { check(); setInterval(check, CHECK_MS); }, INIT_MS);
  console.log('[daily-bewerbungs-report] Scheduler aktiv (täglich 07:00 Berlin).');
}

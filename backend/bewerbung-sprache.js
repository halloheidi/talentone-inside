// Bewerbungen aus fremdsprachigen Funnels.
//
// 1. Sprache je Bewerbung: raw.funnelId → talentone_funnels.perspective_funnel_id
//    (sprache); sonst funnel_id → talentone_funnels; sonst Erkennung auf den
//    Fragetexten (= Sprache des Formulars), Freitext-Antworten als Tiebreak.
// 2. Deutsche Fassung (bewerbungen.uebersetzung), index-gleich zu antworten.
//    - Auswahl-Antworten werden über die Funnel-Fragen-Zuordnung gemappt: die
//      fragen-Liste des Sprach-Funnels trägt je Frage/Option den deutschen Text
//      (text_de). Kein KI-Text, sondern exakt die Option des deutschen Funnels.
//    - Unbekannte Auswahl-Optionen: KI ordnet EINMAL einer deutschen Option zu
//      (nur Kandidaten aus dem DE-Funnel der Stelle, im Code geprüft) → wird in
//      die Zuordnung geschrieben, danach nie wieder KI dafür.
//    - Freitexte (Wohnort, Nachricht …) werden per KI übersetzt, nicht gecacht.
//    Original bleibt unangetastet in antworten/raw.

import { supabase } from './supabase.js';
import { callClaudeWithRetry, parseJsonContent } from './claude.js';

export const UEBERSETZUNG_MODELL = 'claude-sonnet-4-6';
const PREIS_PRO_MIO = { input: 3, output: 15 }; // USD, claude-sonnet-4-6

export const SPRACH_LABEL = {
  de: 'Deutsch', pl: 'Polnisch', en: 'Englisch', ru: 'Russisch', uk: 'Ukrainisch',
  tr: 'Türkisch', ar: 'Arabisch', ro: 'Rumänisch',
};
// Sprachen, für die ein Funnel-Datensatz angelegt werden darf (Check-Constraint talentone_funnels.sprache).
const FUNNEL_SPRACHEN = new Set(['de', 'pl']);

// ─── Erkennung ───────────────────────────────────────────────────────────────
const WOERTER = {
  de: ['und', 'der', 'die', 'das', 'nicht', 'ich', 'ja', 'nein', 'mit', 'habe', 'bin', 'ihr', 'wie', 'wann', 'ab', 'sie', 'du', 'für', 'auf', 'erfahrung', 'bereits', 'welche', 'haben', 'kannst', 'bist', 'hast', 'möchtest', 'wohnort', 'deutsch'],
  pl: ['nie', 'tak', 'się', 'jest', 'czy', 'jak', 'mam', 'jestem', 'doświadczenie', 'pracy', 'praca', 'jako', 'macie', 'możecie', 'od', 'zaraz', 'dobrze', 'trochę', 'chętnie', 'kiedy', 'mówicie', 'po', 'niemiecku', 'angielsku', 'w', 'z', 'na'],
  en: ['the', 'and', 'yes', 'no', 'with', 'have', 'experience', 'work', 'you', 'from', 'when', 'are', 'do', 'your', 'what', 'how', 'english', 'german'],
  tr: ['ve', 'bir', 'evet', 'hayır', 'için', 'ile', 'deneyim', 'çalışma', 'misiniz', 'musunuz', 'var', 'yok'],
  ro: ['și', 'da', 'nu', 'cu', 'pentru', 'experiență', 'lucru', 'aveți', 'sunteți'],
};
const ZEICHEN = { pl: /[ąćęłńśźż]/gi, de: /[äöüß]/gi, tr: /[ğışç]/gi, ro: /[ăâîșț]/gi };

function istMetaWert(v) {
  const s = String(v ?? '').trim();
  if (!s) return true;
  if (/^(true|false|null)$/i.test(s)) return true;
  if (/^[\d\s+()./:-]+$/.test(s)) return true;          // Zahlen, Telefon, Datum
  if (/^\S+@\S+\.\S+$/.test(s)) return true;             // E-Mail
  if (/^https?:\/\//i.test(s)) return true;              // URL
  return false;
}

function bewerteText(text) {
  const s = String(text || '').toLowerCase();
  const score = {};
  if (/[Ѐ-ӿ]/.test(s)) score[/[іїєґ]/.test(s) ? 'uk' : 'ru'] = 50;
  if (/[؀-ۿ]/.test(s)) score.ar = 50;
  const tokens = s.split(/[^a-zäöüßąćęłńóśźżğışçăâîșț]+/i).filter(Boolean);
  for (const [lang, liste] of Object.entries(WOERTER)) {
    const set = new Set(liste);
    score[lang] = (score[lang] || 0) + tokens.filter(t => set.has(t)).length;
  }
  for (const [lang, re] of Object.entries(ZEICHEN)) score[lang] = (score[lang] || 0) + (s.match(re) || []).length * 2;
  return score;
}

function gewinner(score, { min = 3 } = {}) {
  const sorted = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [erst, zweit] = sorted;
  if (!erst || erst[1] < min) return null;
  if (zweit && erst[1] < zweit[1] * 1.5) return null;
  return erst[0];
}

/**
 * Sprache des Formulars aus den Antworten schätzen. Fragetexte bestimmen die
 * Sprache (sie kommen aus dem Funnel), Freitext-Antworten nur, wenn die Fragen
 * nichts hergeben. null = keine Aussage.
 */
export function erkenneSprache(antworten = []) {
  const arr = Array.isArray(antworten) ? antworten : [];
  const fragen = arr.map(a => a?.frage_text || '').join(' \n ');
  const ausFragen = gewinner(bewerteText(fragen));
  if (ausFragen) return ausFragen;
  const frei = arr.map(a => a?.antwort).filter(v => typeof v === 'string' && !istMetaWert(v)).join(' \n ');
  return gewinner(bewerteText(frei), { min: 4 });
}

// ─── Sprache ermitteln ───────────────────────────────────────────────────────
/** → { sprache, quelle: 'funnel'|'erkennung'|'standard', funnel } */
export async function ermittleSprache(bew) {
  const pid = bew?.raw?.funnelId || null;
  if (pid) {
    const { data: f } = await supabase.from('talentone_funnels')
      .select('id, job_id, sprache, fragen, perspective_funnel_id').eq('perspective_funnel_id', pid)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (f) return { sprache: f.sprache || 'de', quelle: 'funnel', funnel: f };
  } else if (bew?.funnel_id) {
    const { data: f } = await supabase.from('talentone_funnels')
      .select('id, job_id, sprache, fragen, perspective_funnel_id').eq('id', bew.funnel_id).maybeSingle();
    if (f) return { sprache: f.sprache || 'de', quelle: 'funnel', funnel: f };
  }
  const erkannt = erkenneSprache(bew?.antworten);
  if (erkannt) return { sprache: erkannt, quelle: 'erkennung', funnel: null };
  return { sprache: 'de', quelle: 'standard', funnel: null };
}

/**
 * Unbekannte Perspective-funnelId mit erkannter Fremdsprache als Sprach-Funnel
 * der Stelle registrieren (idempotent) — damit künftige Eingänge direkt über
 * den Funnel aufgelöst werden und die Zuordnung (fragen) einen Ort hat.
 * Kein Veröffentlichen, keine Änderung am deutschen Funnel.
 */
export async function registriereSprachFunnel({ perspectiveFunnelId, jobId, sprache, funnelName }) {
  if (!perspectiveFunnelId || !jobId || !FUNNEL_SPRACHEN.has(sprache) || sprache === 'de') return null;
  const { data: vorhanden } = await supabase.from('talentone_funnels').select('id, job_id, sprache, fragen, perspective_funnel_id')
    .eq('perspective_funnel_id', perspectiveFunnelId).limit(1).maybeSingle();
  if (vorhanden) return vorhanden;
  const { data, error } = await supabase.from('talentone_funnels').insert({
    job_id: jobId, sprache, funnel_typ: 'perspective', perspective_funnel_id: perspectiveFunnelId,
    veroeffentlicht: false, fragen: [],
    perspective_meta: { registriert_von: 'bewerbung-sprache', funnel_name: funnelName || null, am: new Date().toISOString() },
  }).select('id, job_id, sprache, fragen, perspective_funnel_id').single();
  if (error) { console.warn('[bewerbung-sprache] Sprach-Funnel registrieren:', error.message); return null; }
  console.log(`[bewerbung-sprache] Sprach-Funnel registriert: ${perspectiveFunnelId} (${sprache}) → Job ${jobId}`);
  return data;
}

// ─── Deutsche Kandidaten aus dem DE-Funnel der Stelle ────────────────────────
function norm(s) { return String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' '); }

function profilKeyFuer(raw, frageText) {
  const p = raw?.profile;
  if (!p || typeof p !== 'object') return null;
  const n = norm(frageText);
  for (const [k, v] of Object.entries(p)) if (v && typeof v === 'object' && norm(v.title) === n) return k;
  return null;
}

/** je Profil-Key: { titel: DE-Fragetext, optionen: Set(DE-Antworten) } aus DE-Bewerbungen der Stelle. */
async function ladeDeKandidaten(jobId) {
  const out = {};
  if (!jobId) return out;
  const { data: deFunnels = [] } = await supabase.from('talentone_funnels')
    .select('perspective_funnel_id, fragen').eq('job_id', jobId).eq('sprache', 'de');
  const pids = deFunnels.map(f => f.perspective_funnel_id).filter(Boolean);
  if (pids.length) {
    const { data: rows = [] } = await supabase.from('talentone_bewerbungen')
      .select('raw').eq('job_id', jobId).in('raw->>funnelId', pids).order('created_at', { ascending: false }).limit(300);
    for (const r of rows) {
      for (const [k, v] of Object.entries(r.raw?.profile || {})) {
        if (!v || typeof v !== 'object' || !v.title) continue;
        const e = out[k] || (out[k] = { titel: v.title, optionen: new Set() });
        if (typeof v.value === 'string' && v.value.trim() && v.value.length <= 80) e.optionen.add(v.value.trim());
      }
    }
  }
  // Konfigurierte DE-Fragen (KO-Editor) ergänzen — ohne Profil-Key, nur über Fragetext.
  const fragen = deFunnels.flatMap(f => Array.isArray(f.fragen) ? f.fragen : []);
  return { proKey: out, deFragen: fragen };
}

function koFuer(deFragen, frageDe, antwortDe) {
  const q = deFragen.find(x => norm(x?.text) === norm(frageDe));
  const o = (q?.options || []).find(x => norm(x?.text) === norm(antwortDe));
  return o?.ko === true;
}

function sichereFrage(zuordnung, o, frageDe) {
  let q = zuordnung.find(x => (o.key && x.key === o.key && norm(x.text) === norm(o.frage)) || norm(x.text) === norm(o.frage));
  if (!q) { q = { key: o.key || null, text: o.frage, text_de: frageDe, options: [] }; zuordnung.push(q); }
  if (!q.text_de) q.text_de = frageDe;
  if (!Array.isArray(q.options)) q.options = [];
  return q;
}

/**
 * Bestehende deutsche Fassung mit der (ergänzten) Zuordnung vereinheitlichen —
 * ohne KI. Freitexte bleiben, wie sie sind.
 */
export function wendeZuordnungAn(bew, fragen = []) {
  const antworten = Array.isArray(bew?.antworten) ? bew.antworten : [];
  const u = bew?.uebersetzung;
  if (!u || !Array.isArray(u.antworten) || u.antworten.length !== antworten.length) return null;
  let geaendert = false;
  const neu = u.antworten.map((x, i) => {
    const a = antworten[i];
    const q = fragen.find(f => norm(f.text) === norm(a?.frage_text));
    if (!q) return x;
    const opt = (q.options || []).find(o => norm(o.text) === norm(a?.antwort));
    const y = { ...x };
    if (q.text_de && y.frage_text !== q.text_de && !(norm(a?.frage_text) === norm(y.frage_text))) { y.frage_text = q.text_de; geaendert = true; }
    if (opt?.text_de && y.antwort !== opt.text_de) { y.antwort = opt.text_de; y.quelle = 'zuordnung'; geaendert = true; }
    return y;
  });
  return geaendert ? { ...u, antworten: neu, vereinheitlicht_am: new Date().toISOString() } : null;
}

// ─── Übersetzen ──────────────────────────────────────────────────────────────
function kostenUsd(usage) {
  if (!usage) return 0;
  return ((usage.input_tokens || 0) * PREIS_PRO_MIO.input + (usage.output_tokens || 0) * PREIS_PRO_MIO.output) / 1e6;
}

/**
 * Deutsche Fassung einer Bewerbung bauen. Liefert { uebersetzung, neueZuordnung }.
 * neueZuordnung = ergänzte fragen-Liste des Sprach-Funnels (oder null).
 */
export async function uebersetzeBewerbung({ bew, sprache, sprachFunnel = null, kontext = {} }) {
  const antworten = Array.isArray(bew?.antworten) ? bew.antworten : [];
  const zuordnung = Array.isArray(sprachFunnel?.fragen) ? sprachFunnel.fragen.map(q => ({ ...q, options: [...(q.options || [])] })) : [];
  const { proKey, deFragen } = await ladeDeKandidaten(bew?.job_id || sprachFunnel?.job_id);
  // Antworten, die schon andere Bewerber desselben Funnels wortgleich gegeben haben,
  // sind Auswahl-Optionen → ihre deutsche Fassung wird in der Zuordnung festgehalten.
  const gesehen = {};
  if (bew?.raw?.funnelId) {
    const { data: frueher = [] } = await supabase.from('talentone_bewerbungen').select('id, raw')
      .eq('raw->>funnelId', bew.raw.funnelId).neq('id', bew.id || '00000000-0000-0000-0000-000000000000').limit(300);
    for (const r of frueher) for (const [k, v] of Object.entries(r.raw?.profile || {})) {
      if (v && typeof v.value === 'string') (gesehen[k] || (gesehen[k] = new Set())).add(norm(v.value));
    }
  }
  const ergebnis = antworten.map(a => ({ frage_text: a?.frage_text ?? '', antwort: a?.antwort, quelle: 'unveraendert' }));
  const offen = [];

  antworten.forEach((a, i) => {
    const key = profilKeyFuer(bew?.raw, a?.frage_text);
    const kand = key ? proKey[key] : null;
    const q = zuordnung.find(x => (key && x.key === key) || norm(x.text) === norm(a?.frage_text));
    // Frage: Zuordnung > DE-Titel gleichen Keys > (KI)
    let frageDe = q?.text_de || kand?.titel || null;
    const frageSchonDe = erkenneSprache([{ frage_text: a?.frage_text }]) === 'de' || norm(frageDe) === norm(a?.frage_text);
    if (frageSchonDe) frageDe = a?.frage_text;
    if (frageDe) ergebnis[i].frage_text = frageDe;

    const wert = a?.antwort;
    const opt = (q?.options || []).find(o => norm(o.text) === norm(wert));
    if (opt?.text_de) {
      ergebnis[i].antwort = opt.text_de; ergebnis[i].quelle = 'zuordnung';
      if (opt.ko) ergebnis[i].ko = true;
    } else if (typeof wert === 'string' && !istMetaWert(wert)) {
      offen.push({ i, key, frage: a?.frage_text, antwort: wert, frage_de: frageDe, kandidaten: kand ? [...kand.optionen] : [], wiederholt: !!(key && gesehen[key]?.has(norm(wert)) && wert.length <= 80) });
    } else if (!frageDe && a?.frage_text && !frageSchonDe) {
      offen.push({ i, key, frage: a?.frage_text, antwort: null, frage_de: null, kandidaten: [] });
    }
  });

  let usage = null;
  let neueZuordnung = null;
  if (offen.length) {
    const prompt = `Du bekommst Antworten aus einem ${SPRACH_LABEL[sprache] || sprache}sprachigen Bewerbungsformular${kontext.stelle ? ` für die Stelle „${kontext.stelle}“` : ''}${kontext.firmenname ? ` bei ${kontext.firmenname}` : ''}.
Gib für jeden Eintrag die deutsche Fassung zurück.

REGELN:
- "kandidaten" sind die Antwortoptionen des deutschen Formulars zur selben Frage. Ist die Antwort inhaltlich dieselbe Option, gib als "antwort_de" EXAKT den Kandidatentext zurück (Zeichen für Zeichen) und "typ":"auswahl".
- Sonst übersetze sinngemäß ins Deutsche, "typ":"frei". Namen von Personen und Ortsnamen NICHT übersetzen (Ländernamen ins Deutsche, z. B. „Polska“ → „Polen“). Keine Ergänzungen, nichts weglassen.
- Ist "frage_de" leer, übersetze auch die Frage ("frage_de"). Ist "antwort" null, nur die Frage.
- Antworte NUR mit JSON: {"eintraege":[{"i":0,"frage_de":"…","antwort_de":"…","typ":"auswahl|frei"}]}

EINTRÄGE:
${JSON.stringify(offen.map(o => ({ i: o.i, frage: o.frage, frage_de: o.frage_de, antwort: o.antwort, kandidaten: o.kandidaten })), null, 1)}`;
    const data = await callClaudeWithRetry({ model: UEBERSETZUNG_MODELL, max_tokens: 2000, messages: [{ role: 'user', content: prompt }] });
    usage = data.usage || null;
    const parsed = parseJsonContent(data);
    const eintraege = Array.isArray(parsed?.eintraege) ? parsed.eintraege : [];
    for (const o of offen) {
      const e = eintraege.find(x => Number(x?.i) === o.i);
      if (!e) continue;
      if (!o.frage_de && e.frage_de) {
        ergebnis[o.i].frage_text = String(e.frage_de);
        // Fragetext festhalten, damit dieselbe Frage künftig gleich heißt.
        if (o.key) { sichereFrage(zuordnung, o, ergebnis[o.i].frage_text); neueZuordnung = zuordnung; }
      }
      if (o.antwort == null) continue;
      const antwortDe = typeof e.antwort_de === 'string' ? e.antwort_de.trim() : null;
      if (!antwortDe) continue;
      // Nur echte Kandidaten-Treffer zählen als Zuordnung (im Code geprüft, nicht der KI geglaubt).
      const treffer = o.kandidaten.find(k => norm(k) === norm(antwortDe));
      if (treffer) {
        ergebnis[o.i].antwort = treffer; ergebnis[o.i].quelle = 'zuordnung_neu';
        if (koFuer(deFragen, ergebnis[o.i].frage_text, treffer)) ergebnis[o.i].ko = true;
        const q = sichereFrage(zuordnung, o, ergebnis[o.i].frage_text);
        if (!q.options.some(x => norm(x.text) === norm(o.antwort))) {
          q.options.push({ text: o.antwort, text_de: treffer, quelle: 'ki', ...(ergebnis[o.i].ko ? { ko: true } : {}) });
          neueZuordnung = zuordnung;
        }
      } else {
        ergebnis[o.i].antwort = antwortDe; ergebnis[o.i].quelle = 'ki';
        // Wiederkehrende Antwort ohne deutsches Gegenstück: einmal übersetzt, dann fest.
        if (o.wiederholt && o.key) {
          const q = sichereFrage(zuordnung, o, ergebnis[o.i].frage_text);
          if (!q.options.some(x => norm(x.text) === norm(o.antwort))) { q.options.push({ text: o.antwort, text_de: antwortDe, quelle: 'ki_uebersetzt' }); neueZuordnung = zuordnung; }
        }
      }
    }
  }

  return {
    uebersetzung: {
      von: sprache, nach: 'de', antworten: ergebnis, am: new Date().toISOString(),
      modell: usage ? UEBERSETZUNG_MODELL : null,
      tokens: usage ? { input: usage.input_tokens || 0, output: usage.output_tokens || 0 } : null,
      kosten_usd: Number(kostenUsd(usage).toFixed(5)),
    },
    neueZuordnung,
  };
}

/**
 * Sprache bestimmen und — bei Fremdsprache — einmalig übersetzen; schreibt die
 * Bewerbung. Gibt die aktualisierte Zeile zurück. Wirft nie (Fehler → Log, Original bleibt).
 */
export async function verarbeiteBewerbungSprache(bew, { neuUebersetzen = false, kontext = {} } = {}) {
  try {
    let { sprache, quelle, funnel } = await ermittleSprache(bew);
    if (!funnel && sprache !== 'de' && bew?.raw?.funnelId && bew?.job_id) {
      funnel = await registriereSprachFunnel({ perspectiveFunnelId: bew.raw.funnelId, jobId: bew.job_id, sprache, funnelName: bew.raw.funnelName });
    }
    const patch = { sprache, sprache_quelle: quelle };
    if (sprache !== 'de' && (neuUebersetzen || !bew.uebersetzung)) {
      if (!kontext.stelle && bew.job_id) {
        const { data: j } = await supabase.from('talentone_jobs').select('stelle, talentone_kunden(firmenname)').eq('id', bew.job_id).maybeSingle();
        kontext = { stelle: j?.stelle, firmenname: j?.talentone_kunden?.firmenname, ...kontext };
      }
      const { uebersetzung, neueZuordnung } = await uebersetzeBewerbung({ bew, sprache, sprachFunnel: funnel, kontext });
      patch.uebersetzung = uebersetzung;
      if (neueZuordnung && funnel?.id) {
        const { error } = await supabase.from('talentone_funnels').update({ fragen: neueZuordnung }).eq('id', funnel.id);
        if (error) console.warn('[bewerbung-sprache] Zuordnung speichern:', error.message);
        else funnel.fragen = neueZuordnung;
      }
    }
    const { data, error } = await supabase.from('talentone_bewerbungen').update(patch).eq('id', bew.id).select().single();
    if (error) throw new Error(error.message);
    return data;
  } catch (e) {
    console.warn(`[bewerbung-sprache] ${bew?.id}:`, e.message);
    return bew;
  }
}

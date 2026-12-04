// Sprachvariante (aktuell PL) für Creatives + Ad-Copies einer Stelle.
//
// - uebersetzeFelder:      Slot-/Hook-Texte (Strikt + Layout) berufsnah übersetzen,
//                          Zeilenstruktur + Versalien + *Hervorhebung* bleiben.
// - liesUndUebersetzeKi:   KI-Creatives (Text ist ins Bild gemalt) per Vision lesen
//                          und strukturiert übersetzen (hook / stelle / pill / punkte).
// - entferneTexteAusBild:  gpt-image-2-Edit entfernt alle Schriftzüge/Banner aus dem
//                          logofreien Basisbild (Fallback 'neu': Szene textfrei neu).
// - uebersetzeAdcopy:      Primärtext + Überschriften einer Ad-Copy.
//
// Firmenname, Orte, Zahlen, URLs bleiben unverändert. Anrede: Du-Form wie im Deutschen.

import sharp from 'sharp';
import { callClaudeWithRetry, parseJsonContent } from './claude.js';
import { fetchAsBuffer } from './storage.js';
import { normalizeImageForOpenAI } from './imageops.js';
import { FORMAT_DIMS } from './text-bloecke.js';
import { glossarBlock, glossarVerstoesse } from './uebersetzungs-glossar.js';

const CLAUDE_MODEL = 'claude-sonnet-4-6';
const OPENAI_EDITS_API = 'https://api.openai.com/v1/images/edits';

// Registry der Zielsprachen — neue Sprache = neuer Eintrag + Check-Constraint (Migration).
export const SPRACHEN = {
  pl: {
    code: 'pl',
    label: 'Polnisch',
    kurz: 'PL',
    name: 'Polnisch (polski)',
    regeln: [
      'Anrede in der Du-Form (2. Person Singular, „ty“), so locker wie im Deutschen — NIE „Pan/Pani“.',
      'Geschlechterhinweis „(m/w/d)“ wird zu „(k/m)“.',
      'Berufsbezeichnungen so, wie polnische Handwerker/Fachkräfte sie selbst sagen (z. B. Elektriker → „elektryk“, Monteur → „monter“), nicht wörtlich-amtlich.',
      'Korrekte polnische Diakritika (ą ć ę ł ń ó ś ź ż) — niemals weglassen oder ersetzen.',
    ],
  },
};

export function istSprache(code) { return !!SPRACHEN[code]; }

// deText: deutscher Quelltext → nur relevante Glossar-Begriffe; null → ganzes Glossar.
function sprachBlock(sprache, kontext = {}, deText = null) {
  const s = SPRACHEN[sprache];
  const ctx = [
    kontext.firmenname ? `Firma: "${kontext.firmenname}" (Name NIE übersetzen)` : '',
    kontext.stelle ? `Stelle (DE): "${kontext.stelle}"` : '',
    kontext.region ? `Ort/Region: "${kontext.region}" (Ortsnamen NIE übersetzen)` : '',
  ].filter(Boolean).join('\n');
  return `Zielsprache: ${s.name}.
Du übersetzt Recruiting-Werbung (Meta-Ads) aus dem Deutschen. Ziel: klingt, als hätte ein polnischer Recruiting-Texter es direkt geschrieben — berufsnah, nicht wörtlich.
REGELN:
${s.regeln.map(r => `- ${r}`).join('\n')}
- Firmennamen, Ortsnamen, Zahlen, Beträge, Uhrzeiten, URLs, E-Mails, Emojis unverändert lassen.
- Keine Fakten hinzufügen oder weglassen.
${glossarBlock(sprache, deText)}
${ctx ? `KONTEXT:\n${ctx}` : ''}`;
}

// Glossar-Nachkontrolle: hat die KI trotz Vorgabe eine verbotene Variante gewählt
// (z. B. „trzynastka" für Weihnachtsgeld), wird das JSON EINMAL gezielt korrigiert.
// Nur im Verstoßfall ein zweiter Aufruf. Liefert das (ggf. korrigierte) Objekt.
async function glossarNachkontrolle({ sprache, deText, out }) {
  const verstoesse = glossarVerstoesse(sprache, deText, JSON.stringify(out));
  if (!verstoesse.length) return out;
  console.warn(`[glossar] ${verstoesse.length} Verstoß/Verstöße: ${verstoesse.map(v => `${v.gefunden}→${v.ziel}`).join(', ')} — korrigiere`);
  const prompt = `Korrigiere in diesem JSON NUR die folgenden Begriffe (Beugung an den Satz anpassen, sonst NICHTS ändern, Struktur und Schlüssel exakt gleich):
${verstoesse.map(v => `- „${v.gefunden}" ersetzen durch „${v.ziel}" (deutsch: ${v.de})`).join('\n')}

JSON:
${JSON.stringify(out, null, 2)}

Antworte NUR mit dem korrigierten JSON.`;
  try {
    const data = await callClaudeWithRetry({ model: CLAUDE_MODEL, max_tokens: 3000, messages: [{ role: 'user', content: prompt }] });
    const neu = parseJsonContent(data);
    return neu && typeof neu === 'object' ? neu : out;
  } catch (err) {
    console.warn('[glossar] Korrektur fehlgeschlagen — behalte Original:', err.message);
    return out;
  }
}

/**
 * Übersetzt kurze Creative-Texte. felder = { key: text }.
 * Harte Layout-Regeln: gleiche Zeilenanzahl (\n), Versalien bleiben Versalien,
 * *Wort*-Hervorhebungen bleiben markiert, je Zeile möglichst ≤ Länge des Originals
 * (+20 %), sonst kürzer formulieren. Liefert { key: übersetzung }.
 */
export async function uebersetzeFelder({ felder, sprache, kontext = {} }) {
  const eingabe = Object.fromEntries(Object.entries(felder || {})
    .map(([k, v]) => [k, String(v ?? '')]).filter(([, v]) => v.trim()));
  if (!Object.keys(eingabe).length) return {};
  const deText = Object.values(eingabe).join('\n');
  const prompt = `${sprachBlock(sprache, kontext, deText)}

Übersetze diese Texte aus einer Bild-Anzeige. Sie stehen in festen Textboxen — Platz ist knapp:
- Gleiche Anzahl Zeilen wie das Original (Zeilenumbrüche \\n exakt beibehalten).
- Jede Zeile höchstens ~20 % länger als die deutsche Zeile; wenn Polnisch länger wird, kürzer/knackiger formulieren statt Wort für Wort.
- Original in VERSALIEN → Übersetzung in VERSALIEN.
- Mit *Sternchen* markierte Hervorhebung bleibt markiert (das passende polnische Wort in *…*).
- Trenner wie „  I  “ oder „|“ bleiben an ihrer Stelle.

EINGABE (JSON):
${JSON.stringify(eingabe, null, 2)}

Antworte NUR mit JSON, gleiche Schlüssel: { "<key>": "<übersetzung>" }`;
  const data = await callClaudeWithRetry({ model: CLAUDE_MODEL, max_tokens: 1500, messages: [{ role: 'user', content: prompt }] });
  const out = await glossarNachkontrolle({ sprache, deText, out: parseJsonContent(data) });
  const res = {};
  for (const k of Object.keys(eingabe)) {
    const v = typeof out?.[k] === 'string' ? out[k].trim() : '';
    res[k] = v || eingabe[k]; // nie leer lassen — im Zweifel Original (sichtbar im Editor)
  }
  return res;
}

/**
 * KI-Creative (Text ins Bild gemalt): liest die sichtbaren Texte per Vision und
 * übersetzt sie strukturiert. hookHinweis = bekannter DE-Spruch aus dem Prompt.
 * Liefert { de:{hook,stelle,pill,punkte[]}, uebersetzt:{hook,stelle,pill,punkte[]} }.
 */
export async function liesUndUebersetzeKi({ bildUrl, hookHinweis, sprache, kontext = {} }) {
  const prompt = `${sprachBlock(sprache, kontext)}

AUFGABE: Lies ALLE sichtbaren Texte in dieser deutschen Recruiting-Anzeige (Logo-Schriftzüge und Text auf Kleidung/Fahrzeugen ignorieren) und ordne sie zu:
- "hook": der große Spruch/Hook (Zeilenumbrüche als \\n wie im Bild).${hookHinweis ? ` Bekannter Wortlaut: "${hookHinweis}".` : ''}
- "stelle": der Stellentitel (falls vorhanden, sonst "").
- "pill": die Info-Zeile (Ort | Arbeitszeit | m/w/d o. ä.), Trenner als " | " (sonst "").
- "punkte": Liste der Vorteils-/Benefit-Stichpunkte, Icon-Badges oder CTA-Texte (max. 5, sonst []).
- "hook_box": Lage des Hooks INKLUSIVE seines Banners/Hintergrunds als Rechteck in Bildanteilen 0..1 (x,y = linke obere Ecke, w,h = Breite/Höhe), sonst null.
Dann übersetze jedes Feld (gleiche Zeilenanzahl im hook, Versalien bleiben Versalien, Länge je Zeile max. ~20 % über Deutsch — notfalls knapper formulieren).

Antworte NUR mit JSON:
{ "de": { "hook": "", "stelle": "", "pill": "", "punkte": [] },
  "uebersetzt": { "hook": "", "stelle": "", "pill": "", "punkte": [] },
  "hook_box": { "x": 0, "y": 0, "w": 0, "h": 0 } }`;
  const data = await callClaudeWithRetry({
    model: CLAUDE_MODEL, max_tokens: 1500,
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'url', url: bildUrl } },
      { type: 'text', text: prompt },
    ] }],
  });
  let out = parseJsonContent(data);
  // DE-Text kennen wir erst jetzt (aus dem Bild gelesen) → Nachkontrolle nur auf "uebersetzt".
  if (out?.uebersetzt) {
    const deText = JSON.stringify(out.de || {});
    out = { ...out, uebersetzt: await glossarNachkontrolle({ sprache, deText, out: out.uebersetzt }) };
  }
  const norm = (o) => ({
    hook: String(o?.hook || '').trim(),
    stelle: String(o?.stelle || '').trim(),
    pill: String(o?.pill || '').trim(),
    punkte: Array.isArray(o?.punkte) ? o.punkte.map(p => String(p || '').trim()).filter(Boolean).slice(0, 5) : [],
  });
  const de = norm(out?.de);
  const uebersetzt = norm(out?.uebersetzt);
  if (!uebersetzt.hook && hookHinweis) {
    const f = await uebersetzeFelder({ felder: { hook: hookHinweis }, sprache, kontext });
    uebersetzt.hook = f.hook;
  }
  return { de, uebersetzt, hookBox: normBox(out?.hook_box) };
}

// Rechteck in Bildanteilen säubern (0..1, Mindestgröße) — Vision-Angaben sind grob.
export function normBox(b) {
  if (!b || typeof b !== 'object') return null;
  let [x, y, w, h] = ['x', 'y', 'w', 'h'].map(k => Number(b[k]));
  if (![x, y, w, h].every(Number.isFinite)) return null;
  // Manche Antworten kommen in Promille/Prozent statt 0..1.
  const f = Math.max(x, y, w, h) > 100 ? 1000 : Math.max(x, y, w, h) > 1.5 ? 100 : 1;
  [x, y, w, h] = [x / f, y / f, w / f, h / f];
  x = Math.min(Math.max(x, 0), 1); y = Math.min(Math.max(y, 0), 1);
  w = Math.min(Math.max(w, 0), 1 - x); h = Math.min(Math.max(h, 0), 1 - y);
  return w > 0.01 && h > 0.01 ? { x, y, w, h } : null;
}
export function normBoxen(arr) { return (Array.isArray(arr) ? arr : []).map(normBox).filter(Boolean).slice(0, 12); }

/**
 * Gesichter/Köpfe auf einem (textfreien) Basisbild finden — Gesichter-Check der
 * PL-Ebene. Freie Koordinaten-Schätzung per Vision lag in der Verprobung bis zu 20 %
 * daneben; mit eingeblendetem 5-%-Raster liest das Modell die Lage deutlich genauer
 * ab. Boxen bekommen zusätzlich einen Sicherheitsrand. Liefert [{x,y,w,h}] (0..1),
 * im Fehlerfall [] (Check entfällt dann, Render läuft weiter).
 */
export async function findeGesichter({ bildUrl }) {
  try {
    const { buffer } = await fetchAsBuffer(bildUrl);
    const meta = await sharp(buffer).metadata();
    const H = 1000, W = Math.round((meta.width || 1000) * H / (meta.height || 1000));
    let svg = '';
    for (let i = 1; i < 20; i++) {
      const x = Math.round(W * i / 20), y = Math.round(H * i / 20), gross = i % 2 === 0;
      const st = `stroke="${gross ? '#ff00ff' : '#00ffff'}" stroke-width="${gross ? 2 : 1}" opacity="0.8"`;
      svg += `<line x1="${x}" y1="0" x2="${x}" y2="${H}" ${st}/><line x1="0" y1="${y}" x2="${W}" y2="${y}" ${st}/>`;
      if (gross) svg += `<text x="${x + 3}" y="18" font-size="16" fill="#ff00ff" font-family="sans-serif" font-weight="bold">${i * 5}</text>`
        + `<text x="3" y="${y - 3}" font-size="16" fill="#ff00ff" font-family="sans-serif" font-weight="bold">${i * 5}</text>`;
    }
    const img = await sharp(buffer).resize(W, H)
      .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${svg}</svg>`) }])
      .jpeg({ quality: 85 }).toBuffer();
    const data = await callClaudeWithRetry({
      model: CLAUDE_MODEL, max_tokens: 800,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: img.toString('base64') } },
        { type: 'text', text: 'Über dem Bild liegt ein Raster: Linien alle 5 % (Magenta beschriftet bei 10, 20, … % — oben = x in %, links = y in %). Lies für JEDES sichtbare menschliche Gesicht (Kopf inkl. Haare/Mütze/Helm) anhand der Rasterlinien ab, zwischen welchen Prozentwerten es liegt. Antworte NUR mit JSON: { "gesichter": [ { "x_von": 0, "x_bis": 0, "y_von": 0, "y_bis": 0 } ] }' },
      ] }],
    });
    const roh = parseJsonContent(data)?.gesichter;
    const RAND = 0.01; // Sicherheitsrand je Seite (Anteil der Leinwand; Boxen sind ohnehin großzügig)
    return normBoxen((Array.isArray(roh) ? roh : []).map(b => {
      const [x1, x2, y1, y2] = [b.x_von, b.x_bis, b.y_von, b.y_bis].map(v => Number(v) / 100);
      return { x: x1 - RAND, y: y1 - RAND, w: x2 - x1 + 2 * RAND, h: y2 - y1 + 2 * RAND };
    }).map(b => ({ ...b, x: Math.max(0, b.x), y: Math.max(0, b.y) })));
  } catch (err) {
    console.warn('[sprachvariante] Gesichter-Erkennung fehlgeschlagen:', err.message);
    return [];
  }
}

// Schlüssel für den Übersetzungs-Cache: gleicher deutscher Text (egal welche Zeilen-
// umbrüche, Groß-/Kleinschreibung, Satzzeichen oder *Hervorhebung*) → gleiche Übersetzung.
export function textSchluessel(t) {
  return String(t || '').toLowerCase().replace(/\*/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Übersetzung auf n Zeilen bringen (z. B. Story-Hook mit anderem Umbruch als Quadrat):
// gleiche Zeilenzahl → unverändert, sonst Wörter möglichst gleichmäßig verteilen.
export function aufZeilen(text, n) {
  const t = String(text || '').trim();
  const zeilen = t.split('\n').map(z => z.trim()).filter(Boolean);
  if (!n || n < 1 || zeilen.length === n) return t;
  const saetze = zeilen.join(' ').split(/(?<=[.!?…])\s+/).filter(Boolean);
  if (saetze.length === n) return saetze.join('\n'); // Satzgrenzen bevorzugen
  const woerter = zeilen.join(' ').split(/\s+/).filter(Boolean);
  if (woerter.length <= n) return woerter.join('\n');
  const ziel = woerter.join(' ').length / n;
  const out = []; let akt = [];
  for (const w of woerter) {
    const rest = n - out.length - 1;
    if (akt.length && rest > 0 && (akt.join(' ').length + w.length / 2) >= ziel) { out.push(akt.join(' ')); akt = []; }
    akt.push(w);
  }
  out.push(akt.join(' '));
  return out.join('\n');
}

const PROMPT_TEXT_ENTFERNEN =
  `Entferne aus diesem Werbebild ALLE eingeblendeten Grafik-Texte und Text-Elemente: Schriftzüge, Headlines, ` +
  `Pinselstrich-/Farb-Banner, Text-Balken, Info-Zeilen, Aufzählungspunkte, Icon-Badges, Buttons, Rahmen und Farbflächen hinter Text. ` +
  `Rekonstruiere den Bildhintergrund an diesen Stellen natürlich und nahtlos (gleiche Wand, gleicher Boden, gleiches Licht, gleiche Unschärfe).\n\n` +
  `HARTE REGELN:\n` +
  `1. Personen, Gesichter, Hände, Kleidung (inkl. Logos/Schrift AUF der Kleidung), Werkzeuge, Fahrzeuge und das Motiv bleiben EXAKT unverändert — keine neue Pose, kein neues Gesicht.\n` +
  `2. Bildausschnitt, Perspektive, Farben und Licht bleiben gleich; nichts hinzufügen.\n` +
  `3. Ergebnis ist ein reines Foto ohne jede eingeblendete Schrift, ohne Grafik-Overlays, ohne Wasserzeichen.`;

const PROMPT_NEU_OHNE_TEXT =
  `Erzeuge dieses Motiv neu als reines, fotorealistisches Foto: gleiche Szene, gleiche Personen (Aussehen, Kleidung, Tätigkeit), ` +
  `gleicher Ort, ähnliche Perspektive und Lichtstimmung — aber vollständig OHNE eingeblendete Texte, Banner, Badges, Buttons, ` +
  `Farbflächen oder Grafik-Elemente. Logos/Schrift auf Kleidung dürfen bleiben. Kein Wasserzeichen, kein Rahmen.`;

/**
 * Entfernt eingeblendete Texte aus dem (logofreien) Basisbild.
 * methode: 'entfernen' (Standard, Bild-Edit) | 'neu' (Fallback, Szene textfrei neu).
 * Liefert einen PNG-Buffer in kanonischer Formatgröße.
 */
export async function entferneTexteAusBild({ bildUrl, format, methode = 'entfernen' }) {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY nicht gesetzt.');
  const { buffer: raw } = await fetchAsBuffer(bildUrl);
  const norm = await normalizeImageForOpenAI(raw, { label: 'Creative' });
  const form = new FormData();
  form.append('model', 'gpt-image-2');
  form.append('prompt', methode === 'neu' ? PROMPT_NEU_OHNE_TEXT : PROMPT_TEXT_ENTFERNEN);
  form.append('size', 'auto');
  form.append('quality', 'high');
  form.append('n', '1');
  form.append('image[]', new File([norm.buffer], `creative.${norm.ext}`, { type: norm.contentType }));
  const response = await fetch(OPENAI_EDITS_API, {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }, body: form,
  });
  if (!response.ok) throw new Error(`OpenAI ${response.status}: ${(await response.text()).slice(0, 400)}`);
  const data = await response.json();
  const b64 = data.data?.[0]?.b64_json;
  if (!b64) throw new Error('OpenAI: keine Bild-Daten in Response.');
  const d = FORMAT_DIMS[format] || FORMAT_DIMS.quadrat;
  return sharp(Buffer.from(b64, 'base64')).resize({ width: d.w, height: d.h, fit: 'cover' }).png().toBuffer();
}

/**
 * Ad-Copy übersetzen: Primärtext + ueberschriften (string[]).
 * Links/Platzhalter bleiben unverändert. Liefert { text, ueberschriften }.
 */
export async function uebersetzeAdcopy({ adcopy, sprache, kontext = {} }) {
  const ueberschriften = Array.isArray(adcopy?.ueberschriften) ? adcopy.ueberschriften.map(u => String(u ?? '')) : [];
  const deText = [adcopy?.text || '', ...ueberschriften].join('\n');
  const prompt = `${sprachBlock(sprache, kontext, deText)}

Übersetze diese Meta-Ad-Copy. Absätze, Emojis, Aufzählungszeichen und Links exakt an ihrer Stelle lassen.
- "text" = Primärtext (darf etwas länger werden als Deutsch).
- "ueberschriften" = Headline(s)/Beschreibung: jede ≤ 40 Zeichen bzw. höchstens so lang wie das Original; gleiche Anzahl und Reihenfolge, leere Einträge bleiben leer.

EINGABE (JSON):
${JSON.stringify({ text: adcopy?.text || '', ueberschriften }, null, 2)}

Antworte NUR mit JSON: { "text": "", "ueberschriften": [] }`;
  const data = await callClaudeWithRetry({ model: CLAUDE_MODEL, max_tokens: 3000, messages: [{ role: 'user', content: prompt }] });
  const out = await glossarNachkontrolle({ sprache, deText, out: parseJsonContent(data) });
  const text = String(out?.text || '').trim() || adcopy?.text || '';
  const u = Array.isArray(out?.ueberschriften) ? out.ueberschriften.map(x => String(x ?? '').trim()) : [];
  return { text, ueberschriften: ueberschriften.map((orig, i) => (orig.trim() ? (u[i] || orig) : '')) };
}

/**
 * Längen-Hinweis für den Editor: Zeilen, die deutlich länger als das Original
 * sind (Autofit verkleinert dann die Schrift). Liefert [{ feld, zeile, de, ziel }].
 */
export function laengenWarnungen(de = {}, ziel = {}) {
  const out = [];
  for (const k of Object.keys(ziel)) {
    const a = String(de[k] || '').split('\n'), b = String(ziel[k] || '').split('\n');
    b.forEach((z, i) => {
      const ref = (a[i] || a[a.length - 1] || '').length;
      if (ref && z.length > Math.ceil(ref * 1.3)) out.push({ feld: k, zeile: i + 1, de: ref, ziel: z.length });
    });
  }
  return out;
}

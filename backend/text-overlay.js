// Strikt-Modus Text-Overlay: rendert markenfarbige Schriftzüge deterministisch
// (Puppeteer + eingebettete Display-Fonts) mit EXAKTEN Akten-Hexwerten auf ein
// neutrales Foto-Motiv. 4 Typo-Presets. Kein Aufhellen/Shiften der Markenfarbe.
// Danach ein Farb-Check (Assertion, kein Toleranzband): der exakte Hex MUSS als
// zusammenhängende Fläche im Ergebnis vorkommen.

import sharp from 'sharp';
import { FONT_FACE_CSS, FONT_STACK } from './fonts.js';
import { FORMAT_DIMS, SAFE, mergePositionen } from './text-bloecke.js';
import { fotoDimAlpha, dimLayerHtml, topScrimHtml, bottomScrimHtml, pickInk as ciPickInk } from './creative-ci.js';

export const TEXT_STILE = [
  { id: 'neon',    name: 'Neon-Glow',  beschreibung: 'Versalien mit weichem, mehrschichtigem Schein in Markenfarbe.' },
  { id: 'balken',  name: 'Balken',     beschreibung: 'Weiße Bold-Schrift auf Markenfarb-Balken je Zeile, leicht versetzt.' },
  { id: 'outline', name: 'Outline',    beschreibung: 'Markenfarbe mit feiner Kontur und hartem Schlagschatten.' },
  { id: 'clean',   name: 'Clean Bold', beschreibung: 'Massive Display-Schrift, dezenter Schatten.' },
];
const STIL_IDS = new Set(TEXT_STILE.map(s => s.id));
export function normStil(id) { return STIL_IDS.has(id) ? id : 'clean'; }

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}
function dim(hex, a) { const c = hexToRgb(hex); return c ? `rgba(${c.r},${c.g},${c.b},${a})` : `rgba(0,0,0,${a})`; }
function pickInk(hex) {
  const c = hexToRgb(hex); if (!c) return '#ffffff';
  return (0.2126 * c.r + 0.7152 * c.g + 0.114 * c.b) / 255 > 0.6 ? '#0a0a0a' : '#ffffff';
}

// Baut den Schriftzug-Block je Preset. accent = EXAKTER Akten-Hex (nie verändert).
function buildLinesHtml(zeilen, stil, accent, fontMax) {
  const rows = zeilen.map((line, i) => {
    const txt = escapeHtml(line);
    if (stil === 'balken') {
      const ink = pickInk(accent);
      return `<div data-fit style="align-self:flex-start;max-width:100%;margin-left:${i * 34}px;background:${accent};color:${ink};
        font-family:${FONT_STACK.archivo};font-size:${fontMax}px;line-height:1.06;padding:8px 22px;border-radius:8px;
        white-space:nowrap;overflow:hidden;text-transform:uppercase;box-shadow:0 10px 30px rgba(0,0,0,0.35);">${txt}</div>`;
    }
    // Breiten-fixe Textzeilen (width:100% + nowrap): Autofit verkleinert bis der Text
    // mit Sicherheits-Padding (data-safety → ≥24px je Seite) in die Box passt. Verhindert
    // den Randbeschnitt (u. a. beim 'clean'-Stil).
    if (stil === 'neon') {
      // Regel 5: kein Glow/Farbschein — Markenfarbe mit dezentem Legibilitäts-Schatten.
      return `<div data-fit data-safety style="width:100%;white-space:nowrap;overflow:hidden;font-family:${FONT_STACK.anton};font-size:${fontMax}px;line-height:1.02;letter-spacing:0.01em;
        text-transform:uppercase;color:${accent};
        text-shadow:0 2px 8px rgba(0,0,0,0.45);">${txt}</div>`;
    }
    if (stil === 'outline') {
      return `<div data-fit data-safety style="width:100%;white-space:nowrap;overflow:hidden;font-family:${FONT_STACK.archivo};font-size:${fontMax}px;line-height:1.04;
        text-transform:uppercase;color:${accent};-webkit-text-stroke:3px #ffffff;paint-order:stroke fill;
        text-shadow:5px 5px 0 rgba(0,0,0,0.55);">${txt}</div>`;
    }
    // clean
    return `<div data-fit data-safety style="width:100%;white-space:nowrap;overflow:hidden;font-family:${FONT_STACK.archivo};font-size:${fontMax}px;line-height:1.02;letter-spacing:-0.01em;
      text-transform:uppercase;color:${accent};text-shadow:0 4px 14px rgba(0,0,0,0.5);">${txt}</div>`;
  });
  return rows.join('<div style="height:10px"></div>');
}

// Info-Block unten links (Stellentitel auf CI-Platte, Info-Zeile, Stichpunkte) über
// einem lokalen unteren Verlauf. Oberhalb der unteren Safe-Zone. Schrift schrumpft
// per Autofit (data-fit), Stichpunkte umbrechen innerhalb der Blockbreite.
function buildUntenHtml(unten, format, accent) {
  const ink = ciPickInk(accent);
  const safe = (SAFE[format] || SAFE.quadrat).bottom;
  const k = format === 'story' ? 1.15 : format === 'feed' ? 1.05 : 1;
  const fT = Math.round(64 * k), fP = Math.round(30 * k), fL = Math.round(30 * k);
  const breite = format === 'story' ? 88 : 64;
  const stelle = String(unten.stelle || '').trim();
  const pill = String(unten.pill || '').trim();
  const punkte = (unten.punkte || []).map(p => String(p || '').trim()).filter(Boolean).slice(0, 5);
  return `${bottomScrimHtml(0.72, 1)}
    <div style="position:absolute;left:5.2%;width:${breite}%;bottom:${safe + 28}px;z-index:2;display:flex;flex-direction:column;align-items:flex-start;gap:12px;">
      ${stelle ? `<div data-fit style="align-self:flex-start;max-width:100%;background:${accent};color:${ink};font-family:${FONT_STACK.anton};
        font-size:${fT}px;line-height:1.08;padding:8px 22px;white-space:nowrap;overflow:hidden;text-transform:uppercase;">${escapeHtml(stelle)}</div>` : ''}
      ${pill ? `<div data-fit style="align-self:flex-start;max-width:100%;background:rgba(10,10,10,0.78);color:#fff;font-family:${FONT_STACK.oswald};font-weight:700;
        font-size:${fP}px;line-height:1.2;padding:8px 18px;white-space:nowrap;overflow:hidden;">${escapeHtml(pill)}</div>` : ''}
      ${punkte.length ? `<div style="display:flex;flex-direction:column;gap:6px;font-family:${FONT_STACK.oswald};font-weight:700;font-size:${fL}px;line-height:1.22;
        color:#fff;text-shadow:0 2px 8px rgba(0,0,0,0.6);">${punkte.map(p => `<div style="display:flex;gap:10px;"><span style="color:${accent};">●</span><span>${escapeHtml(p)}</span></div>`).join('')}</div>` : ''}
    </div>`;
}

function autofitScript() {
  document.querySelectorAll('[data-fit]').forEach(el => {
    // data-safety → 48px Reserve (≥24px je Seite) für breiten-fixe Blöcke; sonst
    // altes Verhalten (nur bei echtem Overflow verkleinern, content-sitzende Balken).
    const reserve = el.hasAttribute('data-safety') ? 48 : -1;
    // Breiten-fixe Blöcke (width:100%): scrollWidth == clientWidth, solange der Text
    // passt — daher die ECHTE Textbreite messen (Range), sonst schrumpft jeder Hook
    // bis aufs Minimum (Fehler bis 30.11.2026, betraf alle Strikt-Creatives).
    const textBreite = () => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().width; };
    const zuBreit = () => reserve >= 0 ? textBreite() > el.clientWidth - reserve : el.scrollWidth > el.clientWidth - reserve;
    let size = parseFloat(getComputedStyle(el).fontSize) || 120;
    let guard = 0;
    while (size > 30 && guard < 200 && zuBreit()) { size -= 2; el.style.fontSize = size + 'px'; guard++; }
  });
}

/**
 * Rendert die Schriftzug-Ebene und legt sie auf das (neutrale) Basisbild.
 * @returns {Promise<Buffer>} PNG des fertigen Creatives.
 */
// overlayOnly:true → NUR die Schriftzug-/Scrim-Ebene auf transparentem Grund (für
// die Reel-Ableitung: statisches Overlay über zoomendem Foto). Dann ist baseBuffer
// optional; die Basis wird NICHT gerendert und der Screenshot hat omitBackground.
// unten (optional, Sprachvariante von KI-Creatives): fester Info-Block unten links
// { stelle, pill, punkte[] } — ersetzt die aus dem Bild entfernten Text-Elemente.
export async function renderTextOverlay({ baseBuffer, format = 'quadrat', stil = 'clean', hook, accent, overrides = null, overlayOnly = false, unten = null }) {
  const dims = FORMAT_DIMS[format] || FORMAT_DIMS.quadrat;
  const zeilen = String(hook || '').split('\n').map(l => l.trim()).filter(Boolean);
  const hatUnten = !!(unten && (String(unten.stelle || '').trim() || String(unten.pill || '').trim() || (unten.punkte || []).some(p => String(p || '').trim())));
  if ((!zeilen.length && !hatUnten) || !accent) return overlayOnly ? null : baseBuffer;
  const s = normStil(stil);

  // Default-Position + Feinjustage (Top-Left-Anker, Safe-Zone-geclamped).
  const pos = mergePositionen('strikt', null, format, overrides).hook;
  const baseFont = format === 'story' ? 120 : format === 'feed' ? 104 : 96;
  const fontMax = Math.round(baseFont * (pos.scale || 1));

  let baseImg = '';
  let dimLayer = '';
  if (!overlayOnly) {
    const base = await sharp(baseBuffer).resize(dims.w, dims.h, { fit: 'cover' }).png().toBuffer();
    baseImg = `<img src="data:image/png;base64,${base.toString('base64')}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;">`;
    // Regel 1: Foto bleibt erkennbar — ≤10% Dimmung nur bei sehr hellem Foto.
    dimLayer = dimLayerHtml(await fotoDimAlpha(base), 1);
  }

  // Regel 2: Lesbarkeit NUR lokal — weicher Verlauf über der oberen Textzone (Schriftzug
  // sitzt oben), keine Vollflächen-Abdunklung. 'balken' trägt eigenen Grund.
  const scrim = (s === 'balken' || overlayOnly) ? '' : topScrimHtml(0.55, 1);
  const untenHtml = hatUnten ? buildUntenHtml(unten, format, accent) : '';

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    ${FONT_FACE_CSS}
    *{margin:0;padding:0;box-sizing:border-box;}
  </style></head>
  <body style="width:${dims.w}px;height:${dims.h}px;position:relative;overflow:hidden;background:${overlayOnly ? 'transparent' : '#000'};">
    ${baseImg}
    ${dimLayer}
    ${scrim}
    <div style="position:absolute;left:${(pos.x * 100).toFixed(3)}%;top:${(pos.y * 100).toFixed(3)}%;
      width:${(pos.w * 100).toFixed(3)}%;display:flex;flex-direction:column;align-items:flex-start;z-index:2;">
      ${buildLinesHtml(zeilen, s, accent, fontMax)}
    </div>
    ${untenHtml}
  </body></html>`;

  const puppeteer = (await import('puppeteer')).default;
  // Robustheit: 'load' statt 'networkidle0' (alles ist inline; Schriften wartet
  // fonts.ready ab) und bei einem Hänger einmal mit frischem Browser wiederholen —
  // mehrere MB Base64-Basisbild ließen Chromium auf dem VPS sporadisch hängen.
  for (let versuch = 1; ; versuch++) {
    const browser = await puppeteer.launch({
      headless: true,
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: dims.w, height: dims.h, deviceScaleFactor: 1 });
      await page.setContent(html, { waitUntil: 'load', timeout: 60000 });
      await page.evaluate(() => document.fonts && document.fonts.ready);
      await page.evaluate(autofitScript);
      const png = await page.screenshot({ type: 'png', omitBackground: overlayOnly, clip: { x: 0, y: 0, width: dims.w, height: dims.h } });
      return Buffer.from(png);
    } catch (err) {
      if (versuch >= 2 || !/timeout/i.test(err.message || '')) throw err;
      console.warn(`[text-overlay] Render-Timeout (Versuch ${versuch}) — neuer Versuch mit frischem Browser.`);
    } finally {
      await browser.close().catch(() => {});
    }
  }
}

/**
 * Farb-Assertion ohne Toleranzband: zählt Pixel, die EXAKT einem der Hexwerte
 * entsprechen. Gibt pro Hex den Count + ok zurück (ok = mind. `minPixel` exakte Pixel).
 */
export async function assertExactColors(buffer, hexList, { minPixel = 40 } = {}) {
  const ziele = (hexList || []).map(hexToRgb).map((c, i) => ({ hex: hexList[i], c })).filter(x => x.c);
  if (!ziele.length) return { ok: true, treffer: [] };
  const { data } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const counts = new Array(ziele.length).fill(0);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 250) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    for (let k = 0; k < ziele.length; k++) {
      const c = ziele[k].c;
      if (r === c.r && g === c.g && b === c.b) { counts[k]++; break; }
    }
  }
  const treffer = ziele.map((z, k) => ({ hex: z.hex, exakte_pixel: counts[k], ok: counts[k] >= minPixel }));
  return { ok: treffer.some(t => t.ok), treffer };
}

/* ═══ Sprachvariante: Hook-Platzierung (Box aus dem DE-Original + Gesichter-Check) ═══
   Alles in Leinwand-Anteilen 0..1. Höhen/Breiten sind Schätzungen nach den Stil-
   Metriken oben (buildLinesHtml/buildUntenHtml) — für den Check genau genug. */
// Mittlere Zeichenbreite der Hook-Schrift (Archivo Black, Versalien) je px Schriftgrad —
// an den Renderings der Verprobung 30.11. gemessen (0,69–0,76).
const ZW = 0.74;
function hookBaseFont(format) { return format === 'story' ? 120 : format === 'feed' ? 104 : 96; }

// Geschätzte Hook-Box (Top-Left x/y, w/h) für Text, Stil, Format und Position {x,y,scale};
// zeilen = Box je Zeile (Balken sind unterschiedlich lang → genauerer Gesichter-Check).
export function schaetzeHookBox({ format = 'quadrat', hook, stil = 'clean', pos }) {
  const d = FORMAT_DIMS[format] || FORMAT_DIMS.quadrat;
  const zeilen = String(hook || '').split('\n').map(l => l.trim()).filter(Boolean);
  if (!zeilen.length) return null;
  const font0 = hookBaseFont(format) * (pos.scale || 1);
  const boxW = 0.90 * d.w;
  const balken = normStil(stil) === 'balken';
  let yPx = pos.y * d.h, breite = 0;
  const boxen = [];
  zeilen.forEach((z, i) => {
    const einzug = balken ? i * 34 : 0;
    const roh = z.length * font0 * ZW + (balken ? 44 : 48);
    const font = roh > boxW - einzug ? Math.max(30, (boxW - einzug - 44) / (z.length * ZW)) : font0; // Autofit
    const h = balken ? font * 1.06 + 16 : font * 1.02;
    const w = Math.min(boxW - einzug, z.length * font * ZW + 44);
    boxen.push({ x: pos.x + einzug / d.w, y: yPx / d.h, w: w / d.w, h: h / d.h });
    breite = Math.max(breite, einzug + w);
    yPx += h + 10;
  });
  const hoehe = yPx - 10 - pos.y * d.h;
  return { x: pos.x, y: pos.y, w: breite / d.w, h: hoehe / d.h, zeilen: boxen };
}

// Geschätzte Box des Info-Blocks unten (buildUntenHtml) oder null.
export function schaetzeUntenBox({ format = 'quadrat', unten }) {
  if (!unten) return null;
  const d = FORMAT_DIMS[format] || FORMAT_DIMS.quadrat;
  const k = format === 'story' ? 1.15 : format === 'feed' ? 1.05 : 1;
  const teile = [];
  if (String(unten.stelle || '').trim()) teile.push(64 * k * 1.08 + 16);
  if (String(unten.pill || '').trim()) teile.push(30 * k * 1.2 + 16);
  const punkte = (unten.punkte || []).filter(p => String(p || '').trim()).length;
  if (punkte) teile.push(punkte * 30 * k * 1.22 + (punkte - 1) * 6);
  if (!teile.length) return null;
  const h = teile.reduce((a, b) => a + b, 0) + (teile.length - 1) * 12;
  const unterkante = d.h - ((SAFE[format] || SAFE.quadrat).bottom + 28);
  return { x: 0.052, y: (unterkante - h) / d.h, w: format === 'story' ? 0.88 : 0.64, h: h / d.h };
}

export function boxUeberlappt(a, b, rand = 0) {
  if (!a || !b) return false;
  return a.x < b.x + b.w + rand && b.x < a.x + a.w + rand && a.y < b.y + b.h + rand && b.y < a.y + a.h + rand;
}

/**
 * Position {x,y,scale} für den PL-Hook.
 * 1. Start = Box des deutschen Hooks (gleiche x/y; Schriftgrad so, dass die Zeilen
 *    etwa die Höhe der DE-Box füllen), sonst die übergebene Startposition.
 * 2. Gesichter-Check: überdeckt der Hook ein Gesicht (oder den Info-Block unten),
 *    wird er vertikal in die nächste freie Lage verschoben (Safe-Zonen beachtet),
 *    notfalls etwas kleiner. Findet sich nichts, bleibt die Startlage + warnung.
 * Liefert { pos, box, verschoben, warnung }.
 */
export function platziereHook({ format = 'quadrat', hook, stil = 'clean', deBox = null, start = null, gesichter = [], unten = null }) {
  const zeilen = String(hook || '').split('\n').map(l => l.trim()).filter(Boolean);
  const d = FORMAT_DIMS[format] || FORMAT_DIMS.quadrat;
  const sf = { top: (SAFE[format] || SAFE.quadrat).top / d.h, bottom: (SAFE[format] || SAFE.quadrat).bottom / d.h };
  const def = mergePositionen('strikt', null, format, null).hook;
  let pos = { x: def.x, y: def.y, scale: 1, ...(start || {}) };
  if (deBox && zeilen.length) {
    const balken = normStil(stil) === 'balken';
    const proZeile = (deBox.h * d.h - (zeilen.length - 1) * 10) / zeilen.length;
    const fontH = balken ? (proZeile - 16) / 1.06 : proZeile / 1.02;
    // Breite: längste Zeile (inkl. Balken-Einzug) soll in die DE-Box passen — sonst
    // läuft Polnisch über die Box hinaus in Personen/Gesichter.
    const fontW = Math.min(...zeilen.map((z, i) => (deBox.w * d.w - (balken ? 44 + i * 34 : 48)) / (Math.max(1, z.length) * ZW)));
    const font = Math.min(fontH, fontW);
    pos = {
      x: Math.min(Math.max(deBox.x, 0.03), 0.6),
      y: deBox.y,
      scale: Math.min(1.4, Math.max(0.5, font / hookBaseFont(format))),
    };
  }
  pos.y = Math.min(Math.max(pos.y, sf.top), 1 - sf.bottom - 0.03);
  const untenBox = schaetzeUntenBox({ format, unten });
  const flaeche = (r) => Math.max(0, r.w) * Math.max(0, r.h);
  const schnitt = (a, b) => flaeche({ w: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) });
  // Überdeckung je Kandidat: Anteil der verdeckten Gesichtsfläche (Zeile für Zeile),
  // Info-Block unten und untere Safe-Zone zählen als harte Hindernisse.
  const kosten = (p) => {
    const b = schaetzeHookBox({ format, hook, stil, pos: p });
    if (!b) return 0;
    let k = 0;
    for (const g of gesichter || []) k += b.zeilen.reduce((s, z) => s + schnitt(z, g), 0) / Math.max(flaeche(g), 1e-4);
    if (untenBox && b.zeilen.some(z => schnitt(z, untenBox) > 0)) k += 10;
    if (b.y + b.h > 1 - sf.bottom + 0.005) k += 10;
    return k;
  };
  const TOLERANZ = 0.06; // ≤6 % einer (großzügigen) Gesichts-Box gilt als frei
  const ergebnis = (p, verschoben, warnung = null) => ({ pos: p, box: schaetzeHookBox({ format, hook, stil, pos: p }), verschoben, warnung });
  if (!zeilen.length || kosten(pos) <= TOLERANZ) return ergebnis(pos, false);

  // Suche: erst gleiche Größe in der nächstgelegenen freien Höhe, dann schrittweise
  // kleiner (bis ~45 % des Grundschriftgrads). x bleibt wie im DE-Original.
  let best = { k: kosten(pos), p: pos };
  for (const faktor of [1, 0.9, 0.8, 0.7, 0.6]) {
    const scale = Math.max(0.45, pos.scale * faktor);
    const kandidaten = [];
    for (let y = sf.top; y <= 1 - sf.bottom - 0.03; y += 0.01) kandidaten.push(Math.round(y * 1000) / 1000);
    kandidaten.sort((a, b) => Math.abs(a - pos.y) - Math.abs(b - pos.y));
    for (const y of kandidaten) {
      const p = { ...pos, y, scale };
      const k = kosten(p);
      if (k <= TOLERANZ) return ergebnis(p, true);
      if (k < best.k - 1e-6) best = { k, p };
    }
  }
  // Keine freie Lage: geringste Überdeckung nehmen und melden.
  return ergebnis(best.p, best.p !== pos,
    'Hook überdeckt evtl. ein Gesicht — keine ganz freie Lage gefunden. Bitte über „Text anpassen" prüfen.');
}

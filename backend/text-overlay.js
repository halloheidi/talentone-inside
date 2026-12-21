// Strikt-Modus Text-Overlay: rendert markenfarbige Schriftzüge deterministisch
// (Puppeteer + eingebettete Display-Fonts) mit EXAKTEN Akten-Hexwerten auf ein
// neutrales Foto-Motiv. 4 Typo-Presets. Kein Aufhellen/Shiften der Markenfarbe.
// Danach ein Farb-Check (Assertion, kein Toleranzband): der exakte Hex MUSS als
// zusammenhängende Fläche im Ergebnis vorkommen.

import sharp from 'sharp';
import { FONT_FACE_CSS, FONT_STACK, ARCHIVO_TEXT_FACE_CSS } from './fonts.js';
import { FORMAT_DIMS, SAFE, mergePositionen } from './text-bloecke.js';
import { fotoDimAlpha, dimLayerHtml, topScrimHtml, bottomScrimHtml, pickInk as ciPickInk, contrastRatio as eaContrast, pickInk as eaPickInk } from './creative-ci.js';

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

/* ═══════════════ Modus „Eigene Anzeige“ (Foto + Typografie, keine KI-Szene) ═══════════════
   Drei deterministische Vorlagen: foto_oben | nur_typo | kacheln, je 1:1 / 4:5 / 9:16.
   Farben exakt aus dem CI (haupt + akzent), Überschrift Archivo Black, Text Archivo.
   Story: Schutzzonen oben 250 px / unten 330 px bleiben frei von Text, Logo und Button.
   freigabeFehlt → roter Banner „Freigabe fehlt“ quer über das Foto (nicht versendbar). */


export const EIGENE_ANZEIGE_VORLAGEN = ['foto_oben', 'nur_typo', 'kacheln'];
export const EA_SAFE = { story: { top: 250, bottom: 330 }, feed: { top: 56, bottom: 56 }, quadrat: { top: 48, bottom: 48 } };

function eaRgb(hex) { const c = hexToRgb(hex); return c || { r: 0, g: 0, b: 0 }; }
function eaHex({ r, g, b }) { const h = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'); return `#${h(r)}${h(g)}${h(b)}`; }
export function eaMix(a, b, t) { const x = eaRgb(a), y = eaRgb(b); return eaHex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t }); }
// Farbe so lange zur Zielfarbe ziehen, bis der Kontrast zum Grund reicht (Ton bleibt CI).
function eaKontrastiere(farbe, grund, ziel, min = 3) {
  let f = farbe;
  for (let t = 0.1; t <= 1 && eaContrast(f, grund) < min; t += 0.1) f = eaMix(farbe, ziel, t);
  return f;
}
function eaEsc(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
// *Wort* → Akzentfarbe (Hervorhebung in der Überschrift); Zeilenumbrüche bleiben.
function eaMarkup(s, akzent) {
  return eaEsc(s).replace(/\*([^*]+)\*/g, `<span style="color:${akzent}">$1</span>`).replace(/\n/g, '<br>');
}

const EA_CHECK = (kreis, haken) => `<svg viewBox="0 0 24 24" width="1em" height="1em" style="flex:none;display:block"><circle cx="12" cy="12" r="12" fill="${kreis}"/><path d="M6.6 12.4l3.5 3.4 7.3-7.4" fill="none" stroke="${haken}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const EA_PIN = (farbe) => `<svg viewBox="0 0 24 24" width="0.95em" height="0.95em" style="flex:none;display:block"><path d="M12 2a7 7 0 00-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 00-7-7zm0 9.5A2.5 2.5 0 1112 6.5a2.5 2.5 0 010 5z" fill="${farbe}"/></svg>`;

function eaLogoPlakette(logoUri, hoehe) {
  if (!logoUri) return '';
  return `<div style="background:#fff;border-radius:${Math.round(hoehe * 0.22)}px;padding:${Math.round(hoehe * 0.2)}px ${Math.round(hoehe * 0.3)}px;box-shadow:0 4px 18px rgba(0,0,0,0.18);display:inline-flex;align-items:center;">
    <img src="${logoUri}" style="height:${hoehe}px;max-width:${hoehe * 4.2}px;object-fit:contain;display:block"></div>`;
}

function eaFreigabeBanner(top) {
  return `<div style="position:absolute;left:0;right:0;top:${top}px;z-index:20;background:#dc2626;color:#fff;font-family:${FONT_STACK.archivo};
    font-size:40px;letter-spacing:0.04em;text-align:center;padding:16px 0;box-shadow:0 6px 24px rgba(0,0,0,0.35);">FREIGABE FEHLT · NICHT VERSENDEN</div>`;
}

function eaButton(text, bg, ink, fs) {
  if (!String(text || '').trim()) return '';
  return `<div style="display:inline-flex;align-items:center;gap:12px;background:${bg};color:${ink};font-family:${FONT_STACK.text};font-weight:600;
    font-size:${fs}px;padding:${Math.round(fs * 0.7)}px ${Math.round(fs * 1.3)}px;border-radius:999px;">${eaEsc(text)}</div>`;
}

function eaFuss(text, farbe, fs) {
  if (!String(text || '').trim()) return '';
  return `<div style="display:flex;align-items:center;gap:10px;font-family:${FONT_STACK.text};font-weight:600;font-size:${fs}px;color:${farbe};">${EA_PIN(farbe)}<span>${eaEsc(text)}</span></div>`;
}

// Autofit für Eigene Anzeige: Überschrift schrumpft, bis sie in Breite UND Höhe passt;
// danach (falls nötig) der ganze Textblock, bis er in seinen Rahmen passt.
function eaAutofit() {
  document.querySelectorAll('[data-ea-fit]').forEach(el => {
    const maxH = parseFloat(el.getAttribute('data-maxh') || '0');
    let size = parseFloat(getComputedStyle(el).fontSize) || 100; let g = 0;
    const zuGross = () => el.scrollWidth > el.clientWidth + 1 || (maxH && el.scrollHeight > maxH);
    while (size > 28 && g < 300 && zuGross()) { size -= 2; el.style.fontSize = size + 'px'; g++; }
  });
  // Lesbarkeit vor Vollständigkeit: Fließtext schrumpft höchstens auf 80 %, danach fallen
  // optionale Zeilen weg (data-ea-drop, Reihenfolge = Wert), zuletzt wird die Überschrift kleiner.
  document.querySelectorAll('[data-ea-box]').forEach(box => {
    const voll = () => box.scrollHeight > box.clientHeight + 1;
    let f = 1;
    while (f > 0.8 && voll()) {
      f -= 0.04;
      box.querySelectorAll('[data-ea-scale]').forEach(el => { el.style.fontSize = Math.round(parseFloat(el.getAttribute('data-ea-scale')) * f) + 'px'; });
    }
    const drops = [...box.querySelectorAll('[data-ea-drop]')].sort((a, b) => a.getAttribute('data-ea-drop') - b.getAttribute('data-ea-drop'));
    for (const el of drops) { if (!voll()) break; el.style.display = 'none'; }
    const h = box.querySelector('[data-ea-fit]'); let g = 0;
    while (h && voll() && g < 40) { const s2 = parseFloat(getComputedStyle(h).fontSize); if (s2 <= 52) break; h.style.fontSize = (s2 - 4) + 'px'; g++; }
  });
}

function eaHtmlFotoOben({ dims, format, safe, m, farben, fotoUri, logoUri, freigabeFehlt }) {
  const { haupt, akzent } = farben;
  const ink = eaPickInk(haupt);
  const akz = eaKontrastiere(akzent, haupt, ink, 3);
  const isStory = format === 'story';
  const fotoH = Math.round(dims.h * (isStory ? 0.5 : 0.55));
  const padX = 64;
  const unten = isStory ? safe.bottom : safe.bottom + 8;
  const hFs = isStory ? 104 : format === 'feed' ? 96 : 84;
  const benFs = isStory ? 34 : 28;
  const hatButton = format !== 'quadrat' && m.button;
  const logoTop = isStory ? Math.max(safe.top, 40) : fotoH - 110;
  return `
    <div style="position:absolute;left:0;top:0;width:100%;height:${fotoH}px;overflow:hidden;background:${haupt}">
      ${fotoUri ? `<img src="${fotoUri}" style="width:100%;height:100%;object-fit:cover;object-position:center ${m.bild_fokus || 'center'};display:block">` : ''}
    </div>
    ${freigabeFehlt ? eaFreigabeBanner(Math.round(fotoH * 0.42)) : ''}
    <div style="position:absolute;right:${padX - 24}px;top:${logoTop}px;z-index:5">${eaLogoPlakette(logoUri, isStory ? 78 : 64)}</div>
    <div style="position:absolute;left:0;top:${fotoH}px;width:100%;bottom:0;background:${haupt}"></div>
    <div data-ea-box style="position:absolute;left:${padX}px;right:${padX}px;top:${fotoH + 36}px;bottom:${unten + 32}px;display:flex;flex-direction:column;gap:${isStory ? 24 : 18}px;z-index:3;overflow:hidden">
      ${m.kicker ? `<div data-ea-drop="2" data-ea-scale="${isStory ? 30 : 26}" style="font-family:${FONT_STACK.text};font-weight:600;font-size:${isStory ? 30 : 26}px;letter-spacing:0.08em;text-transform:uppercase;color:${akz}">${eaEsc(m.kicker)}</div>` : ''}
      <div data-ea-fit data-maxh="${Math.round(hFs * 2.3)}" style="font-family:${FONT_STACK.archivo};font-size:${hFs}px;line-height:1.02;text-transform:uppercase;color:${ink};width:100%">${eaMarkup(m.ueberschrift, akz)}</div>
      ${m.unterzeile ? `<div data-ea-drop="1" data-ea-scale="${benFs + 2}" style="font-family:${FONT_STACK.text};font-size:${benFs + 2}px;line-height:1.25;color:${ink};opacity:0.92">${eaEsc(m.unterzeile)}</div>` : ''}
      <div style="display:flex;flex-wrap:wrap;gap:12px">
        ${(m.benefits || []).filter(Boolean).slice(0, 3).map(b => `<div data-ea-scale="${benFs}" style="display:flex;align-items:center;gap:10px;border:2px solid ${eaMix(haupt, ink, 0.45)};border-radius:999px;padding:8px 18px 8px 10px;font-family:${FONT_STACK.text};font-weight:600;font-size:${benFs}px;color:${ink}">${EA_CHECK(akz, haupt)}<span>${eaEsc(b)}</span></div>`).join('')}
      </div>
      <div style="flex:1"></div>
      ${hatButton ? `<div>${eaButton(m.button, akz, eaPickInk(akz), isStory ? 36 : 30)}</div>` : ''}
      ${eaFuss(m.fusszeile, ink, isStory ? 28 : 24)}
    </div>`;
}

function eaHtmlNurTypo({ dims, format, safe, m, farben, logoUri }) {
  const { haupt, akzent } = farben;
  const ink = eaPickInk(haupt);
  const akz = eaKontrastiere(akzent, haupt, ink, 3);
  const isStory = format === 'story';
  const padX = 72;
  const top = isStory ? safe.top : safe.top + 28;
  const unten = isStory ? safe.bottom : safe.bottom + 16;
  const hFs = isStory ? 190 : format === 'feed' ? 160 : 140;
  const benFs = isStory ? 54 : format === 'feed' ? 46 : 40;
  const hatButton = format !== 'quadrat' && m.button;
  const dunkel = eaMix(haupt, '#000000', 0.25);
  return `
    <div style="position:absolute;inset:0;background:linear-gradient(160deg, ${dunkel} 0%, ${haupt} 55%, ${eaMix(haupt, '#ffffff', 0.08)} 100%)"></div>
    <div data-ea-box style="position:absolute;left:${padX}px;right:${padX}px;top:${top}px;bottom:${unten}px;display:flex;flex-direction:column;gap:${isStory ? 34 : 26}px;z-index:3;overflow:hidden">
      ${m.kicker ? `<div><div data-ea-scale="${isStory ? 30 : 26}" style="display:inline-block;background:${akz};color:${eaPickInk(akz)};font-family:${FONT_STACK.text};font-weight:600;font-size:${isStory ? 30 : 26}px;letter-spacing:0.06em;text-transform:uppercase;padding:8px 18px;border-radius:8px">${eaEsc(m.kicker)}</div></div>` : ''}
      <div data-ea-fit data-maxh="${Math.round(hFs * 3.2)}" style="font-family:${FONT_STACK.archivo};font-size:${hFs}px;line-height:0.98;text-transform:uppercase;color:${ink};width:100%">${eaMarkup(m.ueberschrift, akz)}</div>
      ${m.unterzeile ? `<div data-ea-drop="1" data-ea-scale="${benFs}" style="font-family:${FONT_STACK.text};font-size:${benFs}px;line-height:1.25;color:${ink};opacity:0.92">${eaEsc(m.unterzeile)}</div>` : ''}
      <div style="display:flex;flex-direction:column;gap:${isStory ? 22 : 16}px">
        ${(m.benefits || []).filter(Boolean).slice(0, 3).map(b => `<div data-ea-scale="${benFs}" style="display:flex;align-items:center;gap:18px;font-family:${FONT_STACK.text};font-weight:600;font-size:${benFs}px;color:${ink}">${EA_CHECK(akz, haupt)}<span>${eaEsc(b)}</span></div>`).join('')}
      </div>
      <div style="flex:1;min-height:12px"></div>
      ${hatButton ? `<div>${eaButton(m.button, akz, eaPickInk(akz), isStory ? 38 : 32)}</div>` : ''}
      <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:24px">
        <div style="display:flex;flex-direction:column;gap:8px">
          ${m.firma ? `<div data-ea-scale="${isStory ? 34 : 28}" style="font-family:${FONT_STACK.archivo};font-size:${isStory ? 34 : 28}px;color:${ink};text-transform:uppercase">${eaEsc(m.firma)}</div>` : ''}
          ${eaFuss(m.fusszeile, ink, isStory ? 28 : 24)}
        </div>
        ${eaLogoPlakette(logoUri, isStory ? 80 : 64)}
      </div>
    </div>`;
}

function eaHtmlKacheln({ dims, format, safe, m, farben, logoUri }) {
  const { haupt, akzent } = farben;
  const grund = eaMix(haupt, '#ffffff', 0.93);
  const dunkel = eaContrast(haupt, grund) >= 4.5 ? haupt : eaMix(haupt, '#000000', 0.5);
  const hervor = eaKontrastiere(akzent, grund, dunkel, 3);
  const isStory = format === 'story';
  const padX = 56;
  const top = isStory ? safe.top : safe.top + 8;
  const bandInk = eaPickInk(haupt);
  const bandH = isStory ? 0 : (format === 'feed' ? 150 : 130);
  const hFs = isStory ? 112 : format === 'feed' ? 96 : 84;
  const kFs = isStory ? 40 : format === 'feed' ? 34 : 30;
  const kacheln = (Array.isArray(m.kacheln) && m.kacheln.length ? m.kacheln : (m.benefits || []).map(b => ({ titel: b })))
    .filter(k => k && String(k.titel || '').trim()).slice(0, 6);
  const hatButton = format !== 'quadrat' && m.button;
  const kachelHtml = kacheln.map(k => `<div style="background:#fff;border-radius:14px;box-shadow:0 2px 10px rgba(0,0,0,0.06);padding:${isStory ? 28 : 20}px ${isStory ? 24 : 18}px;display:flex;gap:14px;align-items:flex-start;min-height:0">
      <div data-ea-scale="${kFs}" style="font-size:${kFs}px;margin-top:2px">${EA_CHECK(hervor, '#ffffff')}</div>
      <div style="display:flex;flex-direction:column;gap:4px;min-width:0">
        <div data-ea-scale="${kFs}" style="font-family:${FONT_STACK.text};font-weight:600;font-size:${kFs}px;line-height:1.12;color:${dunkel}">${eaEsc(k.titel)}</div>
        ${k.zusatz ? `<div data-ea-scale="${Math.round(kFs * 0.72)}" style="font-family:${FONT_STACK.text};font-size:${Math.round(kFs * 0.72)}px;line-height:1.2;color:${eaMix(dunkel, grund, 0.3)}">${eaEsc(k.zusatz)}</div>` : ''}
      </div></div>`).join('');
  const fussInk = isStory ? dunkel : bandInk;
  const fussBlock = `
      ${m.stelle ? `<div data-ea-scale="${isStory ? 40 : 34}" style="font-family:${FONT_STACK.archivo};font-size:${isStory ? 40 : 34}px;text-transform:uppercase;color:${fussInk};line-height:1.05">${eaEsc(m.stelle)}</div>` : ''}
      ${eaFuss(m.fusszeile, fussInk, isStory ? 28 : 22)}`;
  return `
    <div style="position:absolute;inset:0;background:${grund}"></div>
    <div data-ea-box style="position:absolute;left:${padX}px;right:${padX}px;top:${top}px;bottom:${(isStory ? safe.bottom : bandH) + (isStory ? 0 : 24)}px;display:flex;flex-direction:column;gap:${isStory ? 30 : 20}px;z-index:3;overflow:hidden">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:20px">
        <div data-ea-scale="${isStory ? 28 : 24}" style="font-family:${FONT_STACK.text};font-weight:600;font-size:${isStory ? 28 : 24}px;letter-spacing:0.08em;text-transform:uppercase;color:${dunkel};padding-top:14px">${eaEsc(m.kicker || '')}</div>
        ${eaLogoPlakette(logoUri, isStory ? 72 : 58)}
      </div>
      <div data-ea-fit data-maxh="${Math.round(hFs * 2.3)}" style="font-family:${FONT_STACK.archivo};font-size:${hFs}px;line-height:1.0;text-transform:uppercase;color:${dunkel};width:100%">${eaMarkup(m.ueberschrift, hervor)}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:1fr;gap:${isStory ? 18 : 14}px;min-height:0">${kachelHtml}</div>
      <div style="flex:1"></div>
      ${hatButton ? `<div>${eaButton(m.button, dunkel, eaPickInk(dunkel), isStory ? 36 : 30)}</div>` : ''}
      ${isStory ? `<div style="display:flex;flex-direction:column;gap:8px">${fussBlock}</div>` : ''}
    </div>
    ${isStory ? '' : `<div style="position:absolute;left:0;right:0;bottom:0;height:${bandH}px;background:${haupt};padding:0 ${padX}px;display:flex;flex-direction:column;justify-content:center;gap:8px;z-index:3">${fussBlock}</div>`}`;
}

/**
 * Rendert ein Motiv des Modus „Eigene Anzeige“ in EINEM Format.
 * motiv: { ueberschrift, unterzeile?, benefits[3], kacheln?[6], fusszeile, button?, kicker?, stelle?, firma?, vorlage }
 * farben: { haupt, akzent } (exakte Hex aus dem CI)
 * @returns {Promise<Buffer>} PNG
 */
export async function renderEigeneAnzeige({ vorlage, format = 'quadrat', motiv, farben, fotoBuffer = null, logoUri = null, freigabeFehlt = false }) {
  const dims = FORMAT_DIMS[format] || FORMAT_DIMS.quadrat;
  const safe = EA_SAFE[format] || EA_SAFE.quadrat;
  const v = EIGENE_ANZEIGE_VORLAGEN.includes(vorlage) ? vorlage : 'nur_typo';
  let fotoUri = null;
  if (v === 'foto_oben' && fotoBuffer) {
    const f = await sharp(fotoBuffer).rotate().resize(dims.w, Math.round(dims.h * 0.6), { fit: 'cover', withoutEnlargement: false }).jpeg({ quality: 90 }).toBuffer();
    fotoUri = `data:image/jpeg;base64,${f.toString('base64')}`;
  }
  const args = { dims, format, safe, m: motiv || {}, farben, fotoUri, logoUri, freigabeFehlt: !!freigabeFehlt && v === 'foto_oben' };
  const inner = v === 'foto_oben' ? eaHtmlFotoOben(args) : v === 'kacheln' ? eaHtmlKacheln(args) : eaHtmlNurTypo(args);
  // Banner auch bei Vorlagen ohne Foto, falls ein Foto ohne Freigabe gewählt wurde (Sicherheitsnetz).
  const banner = freigabeFehlt && v !== 'foto_oben' ? eaFreigabeBanner(Math.round(dims.h * 0.42)) : '';
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${FONT_FACE_CSS}${ARCHIVO_TEXT_FACE_CSS}*{margin:0;padding:0;box-sizing:border-box;}</style></head>
  <body style="width:${dims.w}px;height:${dims.h}px;position:relative;overflow:hidden;background:#fff">${inner}${banner}</body></html>`;

  return htmlZuPng(html, dims, eaAutofit);
}

/**
 * Fußzeile für „Konzept nachbauen“: Titel, Zeile „Kunde · Ort · CTA“, Logo auf Platte rechts.
 * hoehe darf größer als textHoehe sein (Story: Rest ist Schutzzone in Leistenfarbe).
 */
export async function renderKonzeptFuss({ breite, hoehe, textHoehe, titel, zeile, grund, zeilenFarbe, logoUri = null, logoGrund = '#ffffff' }) {
  // Lange Titel zweizeilig statt winzig: der Titel bleibt größer als die Zeile darunter.
  const lang = String(titel || '').length > 42;
  const t = Math.round(textHoehe * (lang ? 0.225 : 0.27)), z = Math.round(textHoehe * 0.21), platte = Math.round(textHoehe * 0.68);
  const titelHtml = eaEsc(titel).replace(/\((?:m|w|d|x|gn)(?:\/(?:m|w|d|x|gn))+\)/i, x => `<span style="font-size:0.72em;font-weight:500">${x}</span>`);
  const zeileStil = `font-family:${FONT_STACK.text};white-space:nowrap;overflow:hidden;width:100%;line-height:1.25`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${FONT_FACE_CSS}${ARCHIVO_TEXT_FACE_CSS}*{margin:0;padding:0;box-sizing:border-box;}</style></head>
  <body style="width:${breite}px;height:${hoehe}px;background:${grund};overflow:hidden">
    <div style="height:${textHoehe}px;padding:0 48px;display:flex;align-items:center;gap:32px">
      <div style="flex:1;min-width:0">
        <div data-ea-fit ${lang ? `data-maxh="${Math.round(t * 2.4)}"` : ''} style="${zeileStil};font-weight:700;font-size:${t}px;color:#fff${lang ? ';white-space:normal;line-height:1.15' : ''}">${titelHtml}</div>
        <div data-ea-fit style="${zeileStil};font-weight:600;font-size:${z}px;color:${zeilenFarbe};margin-top:${Math.round(textHoehe * 0.04)}px">${eaEsc(zeile)}</div>
      </div>
      ${logoUri ? `<div style="flex:none;height:${platte}px;min-width:${platte}px;max-width:${platte * 2.2}px;background:${logoGrund};border-radius:${Math.round(platte * 0.16)}px;padding:${Math.round(platte * 0.13)}px;display:flex;align-items:center;justify-content:center">
        <img src="${logoUri}" style="max-height:100%;max-width:100%;object-fit:contain;display:block"></div>` : ''}
    </div>
  </body></html>`;
  return htmlZuPng(html, { w: breite, h: hoehe }, eaAutofit);
}

async function htmlZuPng(html, dims, nachLaden) {
  const puppeteer = (await import('puppeteer')).default;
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
      await page.evaluate(nachLaden);
      const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: dims.w, height: dims.h } });
      return Buffer.from(png);
    } catch (err) {
      if (versuch >= 2 || !/timeout/i.test(err.message || '')) throw err;
      console.warn(`[eigene-anzeige] Render-Timeout (Versuch ${versuch}) — neuer Versuch.`);
    } finally {
      await browser.close().catch(() => {});
    }
  }
}

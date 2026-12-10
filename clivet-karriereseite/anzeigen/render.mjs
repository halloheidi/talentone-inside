// Clivet – neue Anzeigenmotive (deterministisch, echte Fotos, keine KI-Credits)
// Aufruf: node anzeigen/render.mjs [motiv]   → anzeigen/out/<motiv>-<format>.png
import { chromium } from '../../luces-landingpage/node_modules/playwright/index.mjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const IMG = f => 'file://' + path.join(DIR, 'img', f);
const BLAU = '#0078b0';
const logoSvg = fs.readFileSync(path.join(DIR, 'img', 'logo-white.svg'), 'utf8')
  .replace(/<svg[^>]*>/, m => m.replace(/ (width|height)="[^"]*"/g, '').replace('<svg', '<svg class="logo"'));

const FORMATE = {
  quadrat: { w: 1080, h: 1080 },
  feed: { w: 1080, h: 1350 },
  story: { w: 1080, h: 1920 },
};

// fokus: object-position je Format (x% y%)
const TITEL = 'Spannende Jobs <em>im Vertrieb.</em>';
const ORT = 'Deutschlandweit · Vollzeit · (m/w/d)';
const MOTIVE = {
  klima: {
    foto: '4980.jpg', fokus: { quadrat: '50% 45%', feed: '50% 42%', story: '50% 40%' },
    hook: 'Gestalte das Klima von morgen.',
    chips: ['Top-Vergütung', '30 Tage Urlaub', 'Unbefristet'],
  },
  gebiet: {
    foto: '5395.jpg', fokus: { quadrat: '50% 30%', feed: '50% 28%', story: '50% 30%' },
    hook: 'Dein Gebiet. Deine Kunden.',
    chips: ['Eigenverantwortung', 'Top-Vergütung', '30 Tage Urlaub'],
  },
  technik: {
    foto: '4819.jpg', fokus: { quadrat: '55% 35%', feed: '52% 35%', story: '55% 35%' },
    hook: 'Technik verstehen. Projekte gewinnen.',
    chips: ['Onboarding in Italien', 'Weiterbildung', 'Unbefristet'],
  },
  anlage: {
    foto: '4768.jpg', fokus: { quadrat: '62% 35%', feed: '60% 35%', story: '66% 35%' },
    hook: 'Klimatechnik, hinter der du stehst.',
    chips: ['Flache Hierarchien', 'Top-Vergütung', '30 Tage Urlaub'],
  },
  vorteile: {
    foto: '5054.jpg', fokus: { quadrat: '62% 30%', feed: '60% 30%', story: '62% 30%' },
    hook: 'Das erwartet dich bei Clivet:',
    liste: ['Übertarifliches Gehalt', 'Dienstwagen, auch privat*', '30 Tage Urlaub', 'Onboarding in Italien'],
    fuss: '*je nach Position',
  },
};

const HAKEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const PFEIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

function seite(m, fmt) {
  const { w, h } = FORMATE[fmt];
  const chips = m.chips ? `<div class="chips">${m.chips.map(c => `<span class="chip">${HAKEN}${c}</span>`).join('')}</div>` : '';
  const liste = m.liste ? `<ul class="liste">${m.liste.map(l => `<li>${HAKEN}<span>${l}</span></li>`).join('')}</ul>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${w}px;height:${h}px;overflow:hidden}
body{font-family:"Inter","SF Pro Display",system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif;color:#fff;background:${BLAU};-webkit-font-smoothing:antialiased}
.ad{position:relative;width:${w}px;height:${h}px;overflow:hidden}
.foto{position:absolute;overflow:hidden}
.foto img{width:100%;height:100%;object-fit:cover;object-position:${m.fokus[fmt]};display:block}
.panel{position:absolute;background:${BLAU};display:flex;flex-direction:column}
.logochip{position:absolute;z-index:3;background:${BLAU};border-radius:0 0 22px 0;display:flex;align-items:center}
.logo{display:block;width:100%;height:auto;color:#fff}
.kicker{font-weight:750;letter-spacing:-.01em;color:#bfe3f5;line-height:1.15}
h1{font-weight:900;letter-spacing:-.03em;line-height:.98;text-transform:none}
h1 em{font-style:normal;color:#bfe3f5;display:block}
.text{font-weight:500;color:#e6f3fa}
.chips{display:flex;flex-wrap:wrap}
.chip{display:inline-flex;align-items:center;background:rgba(255,255,255,.14);border:2px solid rgba(255,255,255,.35);border-radius:999px;font-weight:650;white-space:nowrap}
.chip svg{flex:none}
.liste{list-style:none;display:grid}
.liste li{display:flex;align-items:center;font-weight:650}
.liste svg{flex:none;background:#fff;color:${BLAU};border-radius:50%}
.fuss{color:#bfe3f5;font-weight:500}
.cta{display:inline-flex;align-items:center;align-self:flex-start;background:#fff;color:${BLAU};font-weight:800;border-radius:999px}
.cta svg{flex:none}
.stempel{position:absolute;z-index:4;border-radius:50%;background:#fff;color:${BLAU};display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:850;line-height:1;transform:rotate(-10deg);box-shadow:0 10px 30px rgba(0,40,70,.25)}
.stempel small{font-size:.36em;font-weight:700;letter-spacing:.08em;text-transform:uppercase;margin-top:.25em}
${CSS[fmt]}
</style></head><body><div class="ad">
<div class="foto"><img src="${IMG(m.foto)}"></div>
<div class="logochip">${logoSvg}</div>
<div class="panel">
  <div class="kicker">${m.hook}</div>
  <h1>${TITEL}</h1>
  <p class="text">${ORT}</p>
  ${chips}${liste}
  <div class="unten"><span class="cta">Jetzt bewerben ${PFEIL}</span>${m.fuss ? `<span class="fuss">${m.fuss}</span>` : ''}</div>
</div>
<div class="stempel">60<small>Sek.</small></div>
</div></body></html>`;
}

const CSS = {
  // Foto rechts, Panel links
  quadrat: `
.foto{right:0;top:0;width:560px;height:1080px}
.panel{left:0;top:0;width:520px;height:1080px;padding:140px 40px 56px 56px;gap:22px}
.logochip{left:0;top:0;width:240px;padding:34px 30px 26px 56px;border-radius:0}
.kicker{font-size:27px}
h1{font-size:76px}
.text{font-size:21px;line-height:1.35}
.chips{flex-direction:column;align-items:flex-start;gap:10px}
.chip{font-size:20px;padding:9px 18px;gap:9px}.chip svg{width:20px;height:20px}
.liste{gap:13px}.liste li{font-size:23px;gap:14px}.liste svg{width:32px;height:32px;padding:6px}
.unten{margin-top:auto;display:flex;flex-direction:column;gap:12px}
.cta{font-size:25px;padding:20px 30px;gap:12px}.cta svg{width:26px;height:26px}
.fuss{font-size:16px}
.stempel{width:150px;height:150px;font-size:58px;left:450px;top:800px}`,
  // Foto oben, Panel unten
  feed: `
.foto{left:0;top:0;width:1080px;height:700px}
.panel{left:0;top:660px;width:1080px;height:690px;border-radius:40px 40px 0 0;padding:54px 68px 60px;gap:20px}
.logochip{left:0;top:0;width:290px;padding:40px 36px 30px 52px}
.kicker{font-size:36px}
h1{font-size:112px}
.text{font-size:26px}
.chips{gap:12px}
.chip{font-size:24px;padding:11px 22px;gap:10px}.chip svg{width:24px;height:24px}
.liste{grid-template-columns:1fr 1fr;gap:16px 26px}.liste li{font-size:27px;gap:14px}.liste svg{width:36px;height:36px;padding:7px}
.unten{margin-top:auto;display:flex;align-items:center;justify-content:space-between}
.cta{font-size:30px;padding:24px 38px;gap:14px}.cta svg{width:30px;height:30px}
.fuss{font-size:19px}
.stempel{width:170px;height:170px;font-size:66px;right:64px;top:560px}`,
  // Foto oben, Panel unten – Text in Safe-Zone (oben 270px, unten 380px frei von Kerninhalt)
  story: `
.foto{left:0;top:0;width:1080px;height:1010px}
.panel{left:0;top:960px;width:1080px;height:960px;border-radius:44px 44px 0 0;padding:62px 72px 300px;gap:20px}
.logochip{left:0;top:870px;width:300px;padding:30px 40px 30px 56px;border-radius:0 26px 0 0}
.kicker{font-size:40px}
h1{font-size:122px}
.text{font-size:29px}
.chips{gap:12px}
.chip{font-size:27px;padding:12px 24px;gap:10px}.chip svg{width:26px;height:26px}
.liste{grid-template-columns:1fr 1fr;gap:16px 26px}.liste li{font-size:30px;gap:14px}.liste svg{width:38px;height:38px;padding:7px}
.unten{margin-top:auto;display:flex;align-items:center;justify-content:space-between}
.cta{font-size:34px;padding:28px 44px;gap:14px}.cta svg{width:34px;height:34px}
.fuss{font-size:20px}
.stempel{width:190px;height:190px;font-size:74px;right:70px;top:840px}`,
};

const nur = process.argv[2];
fs.mkdirSync(path.join(DIR, 'out'), { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
for (const [name, m] of Object.entries(MOTIVE)) {
  if (nur && nur !== name) continue;
  for (const [fmt, { w, h }] of Object.entries(FORMATE)) {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    const tmp = path.join(DIR, 'out', `_${name}-${fmt}.html`);
    fs.writeFileSync(tmp, seite(m, fmt));
    await page.goto('file://' + tmp);
    await page.waitForLoadState('networkidle');
    // Überlauf-Kontrolle: Panelinhalt darf nicht über den Rand laufen
    const ueber = await page.evaluate(() => { const p = document.querySelector('.panel'); const pb = parseFloat(getComputedStyle(p).paddingBottom); const r = p.getBoundingClientRect(); const kids = [...p.children]; const unten = Math.max(...kids.map(k => k.getBoundingClientRect().bottom)); const oben = kids[0].getBoundingClientRect().top - (r.top + parseFloat(getComputedStyle(p).paddingTop)); return Math.round(Math.max(unten - (r.bottom - pb), -oben)); });
    if (ueber > 0) console.warn(`⚠ ${name}-${fmt}: Panel läuft ${ueber}px über`);
    await page.screenshot({ path: path.join(DIR, 'out', `${name}-${fmt}.png`) });
    fs.rmSync(tmp);
    await page.close();
  }
  console.log('✓', name);
}
await browser.close();

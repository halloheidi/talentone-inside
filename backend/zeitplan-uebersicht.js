// Übersicht aller Zeitpläne: Soll-Uhrzeit, letzter Ist-Lauf, Status, Ausfälle.
// Genutzt von der Heute-Seite und vom Tagesbericht („Zeitpläne: n von m gelaufen").
//
// Hintergrund: Elf Läufe starteten ab 13.07.2026 monatelang nie, ohne dass es jemand sah.
// Darum zählt nur ein ohne Fehler BEENDETER Lauf (zeitplan_ergebnis_<name>), nicht der Start.

import { supabase } from './supabase.js';
import { ZEITPLAENE, FREIGABE_SETTING, ERGEBNIS_PREFIX, berlinZeit, feiertagssperre, parseFreigaben } from './zeitplan.js';

const MIN = 60000, TAG = 86400000;
// Geprüft wird stündlich, der Start liegt also bis zu 60 Minuten nach der Soll-Uhrzeit.
const KARENZ = 75 * MIN;
const WOCHENTAGE = { Mon: 'montags', Tue: 'dienstags', Wed: 'mittwochs', Thu: 'donnerstags', Fri: 'freitags', Sat: 'samstags', Sun: 'sonntags' };

const zwei = (n) => String(n).padStart(2, '0');
function tagPlus(tag, n) {
  return new Date(Date.parse(`${tag}T12:00:00Z`) + n * TAG).toISOString().slice(0, 10);
}
/** Berliner Kalendertag + Uhrzeit → Zeitpunkt (ms). */
function berlinNachMs(tag, stunde, minute = 0) {
  const soll = Date.parse(`${tag}T${zwei(stunde)}:${zwei(minute)}:00Z`);
  let t = soll;
  for (let i = 0; i < 2; i++) {
    const z = berlinZeit(new Date(t));
    t += soll - Date.parse(`${z.tag}T${zwei(z.stunde)}:${zwei(z.minute)}:00Z`);
  }
  return t;
}

export function sollText(p) {
  const uhr = `${zwei(p.stunde)}:${zwei(p.abMinute || 0)}`;
  if (p.monatstag) return `am ${p.monatstag}. des Monats ${uhr}`;
  return `${p.wochentag ? WOCHENTAGE[p.wochentag] : 'täglich'} ${uhr}`;
}
const intervallMs = (p) => (p.monatstag ? 31 : p.wochentag ? 7 : 1) * TAG;

/** Letzter Soll-Termin spätestens zu `bis` (ms). */
function letzterTermin(p, bis) {
  const heute = berlinZeit(new Date(bis)).tag;
  for (let i = 0; i < 63; i++) {
    const tag = tagPlus(heute, -i);
    if (p.monatstag && Number(tag.slice(8)) !== p.monatstag) continue;
    const t = berlinNachMs(tag, p.stunde, p.abMinute || 0);
    if (p.wochentag && berlinZeit(new Date(t)).wochentag !== p.wochentag) continue;
    if (t <= bis) return t;
  }
  return null;
}

/** Ende der jüngsten Feiertagssperre (07.01., 0 Uhr) vor `jetzt`. */
function sperrEnde(jetzt) {
  const { tag } = berlinZeit(new Date(jetzt));
  return berlinNachMs(`${tag.slice(0, 4)}-01-07`, 0);
}

/**
 * Rein rechnend, testbar. `settings` = { schluessel: wert } aus talentone_settings.
 * Je Zeitplan:
 *   status   frei | aus | feiertagssperre
 *   rot      frei, und der letzte erfolgreiche Lauf ist älter als zwei Soll-Intervalle
 *   ausfall  letzter fälliger Soll-Termin ohne erfolgreichen Lauf: Grund als Text, sonst null
 *   gezaehlt fließt in „n von m" des Tagesberichts ein
 */
export function bewerteZeitplaene(settings, jetztDate = new Date()) {
  const jetzt = +jetztDate;
  const frei = parseFreigaben(settings[FREIGABE_SETTING]);
  const items = Object.entries(ZEITPLAENE).map(([name, p]) => {
    let e = {};
    try { e = JSON.parse(settings[ERGEBNIS_PREFIX + name] || '{}') || {}; } catch { e = { ok: false, ende: null, fehler: 'Ergebnis nicht lesbar' }; }
    const freigegeben = p.ohneFreigabe || frei.has(name);
    const status = !freigegeben ? 'aus' : (p.kundenmail && feiertagssperre(jetztDate)) ? 'feiertagssperre' : 'frei';
    const out = {
      name, label: p.label, soll: sollText(p), status,
      letzter_lauf: e.start || null, letzter_ok: e.letzter_ok || null,
      fehler: e.fehler || null, laeuft: !!e.start && !e.ende && jetzt - Date.parse(e.start) < KARENZ,
      rot: false, ausfall: null, gezaehlt: false,
    };
    if (status !== 'frei') return out;

    const ok = e.letzter_ok ? Date.parse(e.letzter_ok) : null;
    const seit = frei.get(name) || null;
    // Ab wann lief die Uhr? Letzter Erfolg, Freigabe oder Ende der Sperre, je nachdem was später war.
    const bezug = Math.max(ok || 0, seit ? berlinNachMs(seit, 0) : 0, p.kundenmail && ok ? sperrEnde(jetzt) : 0);
    out.rot = jetzt - bezug > 2 * intervallMs(p);

    const termin = letzterTermin(p, jetzt - KARENZ);
    // Termine am Freigabetag oder davor und Termine in der Feiertagssperre werden nicht erwartet.
    const erwartet = termin && !(seit && berlinZeit(new Date(termin)).tag <= seit)
      && !(p.kundenmail && feiertagssperre(new Date(termin)));
    if (!erwartet) return out;
    if (!ok || ok < termin) {
      const gestartet = e.start && Date.parse(e.start) >= termin;
      out.ausfall = !gestartet ? 'nicht gestartet' : e.fehler || (out.laeuft ? 'läuft noch' : 'gestartet, aber nicht beendet');
    }
    // Verpasste Wochen- und Monatsläufe bleiben im Bericht, bis sie nachgeholt sind.
    out.gezaehlt = !!out.ausfall || jetzt - termin <= TAG + 2 * KARENZ;
    return out;
  });
  const gezaehlt = items.filter(i => i.gezaehlt);
  const ausgefallen = gezaehlt.filter(i => i.ausfall);
  return { items, soll: gezaehlt.length, gelaufen: gezaehlt.length - ausgefallen.length, ausgefallen };
}

/** Wirft bei Datenbankfehler: Eine leere Übersicht darf nicht nach „alles gut" aussehen. */
export async function ladeZeitplanUebersicht(jetzt = new Date()) {
  const schluessel = [FREIGABE_SETTING, ...Object.keys(ZEITPLAENE).map(n => ERGEBNIS_PREFIX + n)];
  const { data, error } = await supabase.from('talentone_settings').select('schluessel, wert').in('schluessel', schluessel);
  if (error) throw new Error(error.message);
  return bewerteZeitplaene(Object.fromEntries((data || []).map(r => [r.schluessel, r.wert])), jetzt);
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Zeile für den Tagesbericht. `u` = Übersicht oder { fehler }. */
export function renderZeitplanZeile(u) {
  const kasten = (farbe, bg, html) => `<div style="margin:0 0 18px;padding:10px 14px;background:${bg};border-left:3px solid ${farbe};border-radius:8px;font-size:13px;color:${farbe};">${html}</div>`;
  if (!u || u.fehler) return kasten('#b91c1c', '#fef2f2', `<strong>Zeitpläne: Prüfung nicht möglich</strong>${u?.fehler ? ` (${esc(u.fehler)})` : ''}`);
  const titel = `<strong>Zeitpläne: ${u.gelaufen} von ${u.soll} gelaufen</strong>`;
  if (!u.ausgefallen.length) return kasten('#166534', '#f0fdf4', titel);
  return kasten('#b91c1c', '#fef2f2', `${titel}<ul style="margin:6px 0 0;padding-left:18px;">${u.ausgefallen.map(a =>
    `<li><strong>${esc(a.label)}</strong> (${esc(a.soll)}): ${esc(a.ausfall)}</li>`).join('')}</ul>`);
}

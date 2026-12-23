// Gemeinsame Zeitprüfung aller Tages-/Wochenläufe (Berliner Zeit) plus Freigabe je Lauf.
//
// Hintergrund: Die alte Prüfung Number(toLocaleString('de-DE', { hour: '2-digit' }))
// ergab Number("09 Uhr") = NaN. Dadurch liefen diese Zeitpläne nie. Damit die Reparatur
// nicht alle auf einmal weckt, startet jeder Lauf erst nach Freigabe:
//   talentone_settings.zeitplaene_aktiv = Namen aus ZEITPLAENE, mit Komma getrennt,
//   am besten mit Freigabedatum: „tagesbericht@2026-12-21". Das Datum sagt der Übersicht
//   (zeitplan-uebersicht.js), ab wann ein Lauf erwartet wird.
// Fehlt der Eintrag oder ist die Datenbank nicht erreichbar, bleibt der Lauf aus.
// Der Liegenbleiber-Wächter lief bereits und braucht keine Freigabe.
//
// Feiertagssperre: Vom 23.12. bis einschließlich 06.01. (jedes Jahr) gehen keine
// automatischen Mails an Kunden raus (kundenmail: true, dazu die Kunden-Erinnerung des
// Liegenbleiber-Wächters). Interne Mails laufen weiter.

import { supabase } from './supabase.js';
import { LAUF_STUNDE } from './liegenbleiber-regeln.js';

export const FREIGABE_SETTING = 'zeitplaene_aktiv';

// kundenmail: Lauf schreibt Kunden an und ruht während der Feiertagssperre.
// einmalProTag: Lauf wird in talentone_settings (zeitplan_lauf_<name>) vermerkt, damit ein
// Neustart innerhalb der Stunde ihn nicht wiederholt. Der Rechnungslauf schützt sich je
// Periode selbst und soll nach einem Abbruch erneut anlaufen dürfen.
// ohneFreigabe: Liegenbleiber-Wächter, startet selbst (ab der vollen Stunde, holt nach
// Neustart nach) und meldet hier nur sein Ergebnis.
export const ZEITPLAENE = {
  bestandskunden_sync:   { label: 'Bestandskunden-Abgleich', stunde: 3 },
  meta_sync:             { label: 'Meta-Zahlen', stunde: 5 },
  monatsrechnungen:      { label: 'Monatsrechnungen', stunde: 6, monatstag: Number(process.env.BILLING_TRIGGER_DAY || 25), einmalProTag: false },
  tagesbericht:          { label: 'Tagesbericht Bewerbungen', stunde: 7 },
  wochenbericht:         { label: 'Wochenbericht Bewerbungen', stunde: 7, abMinute: 30, wochentag: 'Mon' },
  liegenbleiber:         { label: 'Liegenbleiber-Wächter', stunde: LAUF_STUNDE, ohneFreigabe: true },
  kampagnen_meilenstein: { label: '30-Tage-Meilensteine', stunde: 8 },
  close_wochennotiz:     { label: 'Close-Wochennotiz', stunde: 8, wochentag: 'Mon' },
  golive_erinnerung:     { label: 'Go-Live-Erinnerung', stunde: 9 },
  update_erinnerung:     { label: 'Update-Erinnerung', stunde: 9 },
  rechnungserinnerung:   { label: 'Rechnungserinnerung', stunde: 9, kundenmail: true },
  kunden_feedback:       { label: 'Kunden-Feedback', stunde: 10, wochentag: 'Fri', kundenmail: true },
};

const FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin', hourCycle: 'h23', weekday: 'short',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** Berliner Uhrzeit: { stunde 0–23, minute, wochentag 'Mon'…'Sun', tag 'YYYY-MM-DD' } */
export function berlinZeit(d = new Date()) {
  const t = Object.fromEntries(FMT.formatToParts(d).map(p => [p.type, p.value]));
  return { stunde: Number(t.hour), minute: Number(t.minute), wochentag: t.weekday, tag: `${t.year}-${t.month}-${t.day}` };
}

export function imZeitfenster({ stunde, abMinute = 0, wochentag, monatstag }, d = new Date()) {
  const z = berlinZeit(d);
  return z.stunde === stunde && z.minute >= abMinute && (!wochentag || z.wochentag === wochentag)
    && (!monatstag || Number(z.tag.slice(8)) === monatstag);
}

/** true vom 23.12. bis einschließlich 06.01. (Berliner Kalendertag). */
export function feiertagssperre(d = new Date()) {
  const monatTag = berlinZeit(d).tag.slice(5);
  return monatTag >= '12-23' || monatTag <= '01-06';
}

async function leseSetting(schluessel) {
  const { data, error } = await supabase.from('talentone_settings')
    .select('wert').eq('schluessel', schluessel).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.wert || '';
}

/** „a@2026-12-21, b" → Map { a → '2026-12-21', b → null } */
export function parseFreigaben(wert) {
  return new Map(String(wert || '').split(/[,;]/).map(t => t.trim()).filter(Boolean)
    .map(t => { const [name, seit] = t.split('@').map(x => x.trim()); return [name, seit || null]; }));
}

/** Ist der Lauf in talentone_settings freigegeben? Wirft bei Datenbankfehler. */
export async function istFreigegeben(name) {
  return parseFreigaben(await leseSetting(FREIGABE_SETTING)).has(name);
}

/** true, wenn der Lauf jetzt starten soll: Zeitfenster, Freigabe, heute noch nicht gelaufen. */
export async function sollStarten(name, jetzt = new Date()) {
  const plan = ZEITPLAENE[name];
  if (!plan) throw new Error(`Unbekannter Zeitplan: ${name}`);
  if (!imZeitfenster(plan, jetzt)) return false;
  if (plan.kundenmail && feiertagssperre(jetzt)) {
    console.log(`[zeitplan] ${name}: Feiertagssperre für Kundenmails, übersprungen.`);
    return false;
  }
  try {
    if (!(await istFreigegeben(name))) {
      console.log(`[zeitplan] ${name}: nicht freigegeben, übersprungen.`);
      return false;
    }
    if (plan.einmalProTag === false) return true;
    const { tag } = berlinZeit(jetzt);
    const schluessel = `zeitplan_lauf_${name}`;
    if (await leseSetting(schluessel) === tag) return false;
    const { error } = await supabase.from('talentone_settings')
      .upsert({ schluessel, wert: tag, updated_at: jetzt.toISOString(), updated_by: 'zeitplan' }, { onConflict: 'schluessel' });
    if (error) throw new Error(error.message);
    return true;
  } catch (e) {
    console.warn(`[zeitplan] ${name}: ${e.message}, übersprungen.`);
    return false;
  }
}

/* ───────────── Laufergebnis ─────────────
   Die Laufmarke belegt nur den Start. Am 22.12.2026 startete der Tagesbericht pünktlich und
   stürzte sofort ab, die Marke sah trotzdem gesund aus. Deshalb schreibt jeder Lauf Start,
   Ende und Fehler nach talentone_settings.zeitplan_ergebnis_<name>. */

export const ERGEBNIS_PREFIX = 'zeitplan_ergebnis_';
const NICHTS_ZU_TUN = ['no_data', 'nichts_faellig'];

/** Fehlertext aus dem Rückgabewert eines Laufs, null = in Ordnung. */
export function fehlerImErgebnis(r) {
  if (!r || typeof r !== 'object') return null;
  if (r.error) return String(r.error);
  if (r.skipped) return `übersprungen: ${r.reason || 'läuft bereits'}`;
  if (r.errors?.length) return `${r.errors.length} Fehler: ${r.errors[0]?.error || r.errors[0]}`;
  if (r.easybill?.fehler) return `${r.easybill.fehler} Fehler beim easybill-Abruf`;
  if (r.konten && r.konto_fehler?.length >= r.konten) return 'alle Werbekonten mit Fehler';
  const mails = (r.results || []).filter(x => x?.sent === false).length
    + (r.aktionen || []).filter(x => String(x?.ergebnis).startsWith('Fehler')).length;
  if (mails) return `${mails} Meldung(en) nicht gesendet`;
  if (r.sent === false && !NICHTS_ZU_TUN.includes(r.reason)) return 'Mail nicht gesendet';
  return null;
}

async function schreibeErgebnis(name, wert) {
  try {
    const { error } = await supabase.from('talentone_settings').upsert({
      schluessel: ERGEBNIS_PREFIX + name, wert: JSON.stringify(wert),
      updated_at: new Date().toISOString(), updated_by: 'zeitplan',
    }, { onConflict: 'schluessel' });
    if (error) throw new Error(error.message);
  } catch (e) { console.warn(`[zeitplan] ${name}: Ergebnis nicht gespeichert: ${e.message}`); }
}

/** Führt den Lauf aus und hält Start, Ende und Fehler fest. Wirft nie. */
export async function protokolliereLauf(name, fn) {
  const start = new Date().toISOString();
  let letzter_ok = null;
  try { letzter_ok = JSON.parse(await leseSetting(ERGEBNIS_PREFIX + name) || '{}').letzter_ok || null; }
  catch (e) { console.warn(`[zeitplan] ${name}: ${e.message}`); }
  await schreibeErgebnis(name, { start, letzter_ok });
  let fehler;
  try { fehler = fehlerImErgebnis(await fn()); }
  catch (e) { fehler = e?.message || String(e); }
  if (fehler) console.error(`[zeitplan] ${name}: ${fehler}`);
  await schreibeErgebnis(name, {
    start, ende: new Date().toISOString(), ok: !fehler,
    fehler: fehler ? fehler.slice(0, 300) : null, letzter_ok: fehler ? letzter_ok : start,
  });
}

/** Zeitfenster + Freigabe prüfen, dann mit Protokoll ausführen. */
export async function starteLauf(name, fn, jetzt = new Date()) {
  if (await sollStarten(name, jetzt)) await protokolliereLauf(name, fn);
}

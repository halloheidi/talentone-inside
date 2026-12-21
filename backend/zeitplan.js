// Gemeinsame Zeitprüfung aller Tages-/Wochenläufe (Berliner Zeit) plus Freigabe je Lauf.
//
// Hintergrund: Die alte Prüfung Number(toLocaleString('de-DE', { hour: '2-digit' }))
// ergab Number("09 Uhr") = NaN. Dadurch liefen diese Zeitpläne nie. Damit die Reparatur
// nicht alle auf einmal weckt, startet jeder Lauf erst nach Freigabe:
//   talentone_settings.zeitplaene_aktiv = Namen aus ZEITPLAENE, mit Komma getrennt.
// Fehlt der Eintrag oder ist die Datenbank nicht erreichbar, bleibt der Lauf aus.
// Der Liegenbleiber-Wächter lief bereits und braucht keine Freigabe.
//
// Feiertagssperre: Vom 23.12. bis einschließlich 06.01. (jedes Jahr) gehen keine
// automatischen Mails an Kunden raus (kundenmail: true, dazu die Kunden-Erinnerung des
// Liegenbleiber-Wächters). Interne Mails laufen weiter.

import { supabase } from './supabase.js';

export const FREIGABE_SETTING = 'zeitplaene_aktiv';

// kundenmail: Lauf schreibt Kunden an und ruht während der Feiertagssperre.
// einmalProTag: Lauf wird in talentone_settings (zeitplan_lauf_<name>) vermerkt, damit ein
// Neustart innerhalb der Stunde ihn nicht wiederholt. Der Rechnungslauf schützt sich je
// Periode selbst und soll nach einem Abbruch erneut anlaufen dürfen.
export const ZEITPLAENE = {
  monatsrechnungen:      { stunde: 6, einmalProTag: false },
  rechnungserinnerung:   { stunde: 9, kundenmail: true },
  golive_erinnerung:     { stunde: 9 },
  close_wochennotiz:     { stunde: 8, wochentag: 'Mon' },
  update_erinnerung:     { stunde: 9 },
  tagesbericht:          { stunde: 7 },
  wochenbericht:         { stunde: 7, abMinute: 30, wochentag: 'Mon' },
  kampagnen_meilenstein: { stunde: 8 },
  meta_sync:             { stunde: 5 },
  kunden_feedback:       { stunde: 10, wochentag: 'Fri', kundenmail: true },
  bestandskunden_sync:   { stunde: 3 },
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

export function imZeitfenster({ stunde, abMinute = 0, wochentag }, d = new Date()) {
  const z = berlinZeit(d);
  return z.stunde === stunde && z.minute >= abMinute && (!wochentag || z.wochentag === wochentag);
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

/** Ist der Lauf in talentone_settings freigegeben? Wirft bei Datenbankfehler. */
export async function istFreigegeben(name) {
  return (await leseSetting(FREIGABE_SETTING)).split(/[,;]/).map(s => s.trim()).includes(name);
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

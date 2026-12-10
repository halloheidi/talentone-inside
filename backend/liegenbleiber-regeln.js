// Liegenbleiber-Wächter: ALLE Schwellen an EINER Stelle. Werte = Werktage
// (Mo–Fr ohne bundesweite Feiertage). null = auf dieser Ebene keine Meldung.
//
// warnung       → Mail „Liegt seit n Tagen: …" an die Empfänger + Heute-Kachel
// eskalation    → Mail „!!!!!!!!!! Liegt seit n Tagen: …" + Heute-Kachel
// kunde         → automatische Erinnerung AN DEN KUNDEN (nur Stufe b)
//
// Empfänger der internen Mails: talentone_settings.liegenbleiber_empfaenger
// (Komma/Semikolon-getrennt), Fallback EMPFAENGER_DEFAULT.

export const STUFEN = {
  creatives_ohne_review: {
    kurz: 'a',
    label: 'Creatives fertig, keine Review-Runde versendet',
    warnung: 3, eskalation: 5, kunde: null,
    tab: 'creatives',
  },
  review_ohne_reaktion: {
    kurz: 'b',
    label: 'Review versendet, Kunde reagiert nicht',
    warnung: null, eskalation: 7, kunde: 4,
    tab: 'creatives',
  },
  freigabe_funnel_nicht_live: {
    kurz: 'c',
    label: 'Freigegeben, Funnel nicht live',
    warnung: 3, eskalation: 5, kunde: null,
    tab: 'funnel',
  },
  aenderungen_ohne_runde: {
    kurz: 'd',
    label: 'Änderungswünsche, keine neue Runde',
    warnung: 2, eskalation: null, kunde: null,
    tab: 'creatives',
  },
  live_ohne_kampagne: {
    kurz: 'e',
    label: 'Funnel live, Kampagne/Go-Live-Checkliste offen',
    warnung: 2, eskalation: null, kunde: null,
    tab: 'funnel',
  },
  ohne_bewegung: {
    kurz: 'f',
    label: 'In Vorbereitung ohne jede Bewegung',
    warnung: 7, eskalation: null, kunde: null,
    tab: 'stelle',
  },
};

// Projekt-Status, die als „Stelle in Vorbereitung" gelten.
export const STATUS_VORBEREITUNG = [
  'vorbereitung', 'kickoff_vereinbart', 'onboarding', 'golive_vereinbart',
  'warte_auf_go', 'feedbackschleife', 'go',
];

// Stufe e gilt zusätzlich für frisch live gegangene Stellen (sonst meldet jede
// Altstelle mit offener Checkliste dauerhaft).
export const LIVE_FENSTER_TAGE = 30;

// Go-Live-Checkliste gilt als offen, solange einer dieser kritischen Punkte fehlt.
export const CHECKLISTE_KRITISCH = ['webhook_eingetragen', 'pixel_hinterlegt', 'capi_hinterlegt'];

// Kunden-Erinnerung (Stufe b) nur in diesem Fenster: ab `kunde` bis höchstens
// so viele Werktage. Danach ist es zu spät für eine automatische Erinnerung —
// dann eskaliert intern, der Kunde bekommt nichts Verspätetes.
export const KUNDE_ERINNERUNG_MAX_WERKTAGE = 6;

// Kunden mit diesem Namensteil sind grundsätzlich ausgenommen (Testkunden).
export const AUSNAHME_KUNDE_ENTHAELT = '(TEST)';

// Erstlauf: einmalig Altbestand still protokollieren + Sammelmail; danach nur neue Fälle.
export const ERSTLAUF_SETTING = 'liegenbleiber_erstlauf_am';

export const EMPFAENGER_SETTING = 'liegenbleiber_empfaenger';
export const EMPFAENGER_DEFAULT = 'info@nowagwirth.de';

export const BETREFF_ESKALATION_PREFIX = '!!!!!!!!!! ';

// Täglicher Lauf (Berlin-Zeit).
export const LAUF_STUNDE = 8;
export const LAUF_MINUTE = 30;

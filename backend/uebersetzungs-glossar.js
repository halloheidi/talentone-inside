// Übersetzungsglossar DE → Zielsprache für Recruiting-Fachbegriffe.
//
// Zweck: Begriffe wie „Weihnachtsgeld" sollen in JEDEM Lauf gleich übersetzt
// werden (Creatives, Vision-Lesen, Ad-Copies), statt dass die KI je Lauf neu wählt
// (Sonnberg 03.12.: „trzynastka" vs. „dodatek świąteczny" in derselben Stelle).
//
// Eintrag: { de, ziel, nicht? }
//   de    – deutscher Begriff (Grundform; Erkennung case-insensitiv als Teilwort)
//   ziel  – verbindliche Übersetzung (Grundform; Beugung passend zum Satz erlaubt)
//   nicht – Varianten, die für DIESEN Begriff NICHT verwendet werden dürfen
//
// Neue Begriffe einfach hier ergänzen. Reihenfolge: spezifisch vor allgemein.

export const GLOSSAR = {
  pl: [
    // Gehalt & Zulagen
    { de: 'Weihnachts- und Urlaubsgeld', ziel: 'dodatek świąteczny i urlopowy', nicht: ['trzynastka', 'wynagrodzenie świąteczne'] },
    { de: 'Weihnachtsgeld', ziel: 'dodatek świąteczny', nicht: ['trzynastka', 'trzynasta pensja', 'premia świąteczna', 'wynagrodzenie świąteczne'] },
    { de: 'Urlaubsgeld', ziel: 'dodatek urlopowy', nicht: ['wczasy pod gruszą', 'wynagrodzenie urlopowe'] },
    { de: '13. Monatsgehalt', ziel: 'trzynasta pensja' },
    { de: 'übertarifliche Bezahlung', ziel: 'wynagrodzenie powyżej stawek taryfowych' },
    { de: 'Tariflohn', ziel: 'wynagrodzenie według taryfy' },
    { de: 'pünktliche Bezahlung', ziel: 'terminowa wypłata' },
    { de: 'Zuschläge', ziel: 'dodatki' },
    { de: 'Überstunden', ziel: 'nadgodziny' },
    { de: 'Prämie', ziel: 'premia' },
    { de: 'betriebliche Altersvorsorge', ziel: 'zakładowy program emerytalny' },
    { de: 'vermögenswirksame Leistungen', ziel: 'dopłaty do oszczędzania (VL)' },
    // Fahrzeug & Ausstattung
    { de: 'Firmenwagen', ziel: 'samochód służbowy', nicht: ['auto służbowe', 'samochód firmowy', 'auto firmowe'] },
    { de: 'Firmenfahrzeug', ziel: 'samochód służbowy', nicht: ['auto służbowe', 'samochód firmowy', 'auto firmowe'] },
    { de: 'Privatnutzung', ziel: 'do użytku prywatnego' },
    { de: 'Tankkarte', ziel: 'karta paliwowa' },
    { de: 'Arbeitskleidung', ziel: 'odzież robocza' },
    { de: 'Werkzeug', ziel: 'narzędzia' },
    { de: 'Messtechnik', ziel: 'sprzęt pomiarowy' },
    // Vertrag & Arbeitszeit
    { de: 'unbefristeter Arbeitsvertrag', ziel: 'umowa o pracę na czas nieokreślony' },
    { de: 'unbefristet', ziel: 'na czas nieokreślony' },
    { de: 'Probezeit', ziel: 'okres próbny' },
    { de: 'Urlaubstage', ziel: 'dni urlopu' },
    { de: 'Vollzeit', ziel: 'pełny etat' },
    { de: 'Teilzeit', ziel: 'niepełny etat' },
    { de: '4-Tage-Woche', ziel: '4-dniowy tydzień pracy' },
    { de: 'Feierabend', ziel: 'koniec pracy' },
    { de: 'Weiterbildung', ziel: 'szkolenia' },
    { de: 'Einarbeitung', ziel: 'wdrożenie' },
    // Berufe & Rollen
    { de: 'Elektroniker', ziel: 'elektryk' },
    { de: 'Monteur', ziel: 'monter' },
    { de: 'Anlagenmechaniker SHK', ziel: 'monter instalacji sanitarnych, grzewczych i klimatyzacyjnych' },
    { de: 'Fensterbauer', ziel: 'monter okien' },
    { de: 'Geselle', ziel: 'czeladnik' },
    { de: 'Meister', ziel: 'mistrz' },
    { de: 'Quereinsteiger', ziel: 'osoba bez doświadczenia w branży' },
    { de: 'Baustelle', ziel: 'budowa' },
    { de: 'Kundendienst', ziel: 'serwis' },
    // Bewerbung
    { de: 'Bewerbung', ziel: 'zgłoszenie' },
    { de: 'Jetzt bewerben', ziel: 'Aplikuj teraz' },
    { de: 'ohne Lebenslauf', ziel: 'bez CV' },
  ],
};

const norm = (s) => String(s || '').toLowerCase();

/**
 * Glossar-Einträge, deren DE-Begriff im Eingabetext vorkommt. Ohne Text → alle
 * (z. B. Vision-Lesen, wo der DE-Text erst im Bild steht).
 */
export function relevanteBegriffe(sprache, deText = null) {
  const liste = GLOSSAR[sprache] || [];
  if (deText == null) return liste;
  const t = norm(deText);
  return liste.filter(e => t.includes(norm(e.de)));
}

/** Prompt-Block mit den verbindlichen Begriffen (leer, wenn nichts relevant). */
export function glossarBlock(sprache, deText = null) {
  const eintraege = relevanteBegriffe(sprache, deText);
  if (!eintraege.length) return '';
  const zeilen = eintraege.map(e =>
    `- „${e.de}" → „${e.ziel}"${e.nicht?.length ? ` (NICHT: ${e.nicht.map(n => `„${n}"`).join(', ')})` : ''}`);
  return `GLOSSAR — VERBINDLICH (diese Übersetzungen IMMER verwenden; Beugung an den Satz anpassen ist erlaubt, Synonyme nicht):
${zeilen.join('\n')}`;
}

/**
 * Prüft eine Übersetzung auf verbotene Varianten. Liefert
 * [{ de, ziel, gefunden }] — leer, wenn alles glossarkonform ist.
 * Nur Einträge, deren DE-Begriff im Original vorkam (sonst kann z. B. ein echtes
 * „13. Monatsgehalt" korrekt „trzynasta pensja" heißen).
 */
export function glossarVerstoesse(sprache, deText, zielText) {
  const z = norm(zielText);
  const out = [];
  for (const e of relevanteBegriffe(sprache, deText)) {
    for (const n of e.nicht || []) {
      if (z.includes(norm(n))) out.push({ de: e.de, ziel: e.ziel, gefunden: n });
    }
  }
  return out;
}

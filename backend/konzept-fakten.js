// Faktencheck für „Konzept nachbauen“: Zahlen im Bildtext müssen in den Stellenangaben
// vorkommen, und die gelesenen Texte müssen den bestellten entsprechen. Reine Funktionen.

const ZAHLWORT = { zwei: '2', drei: '3', vier: '4', fünf: '5', sechs: '6', sieben: '7', acht: '8', neun: '9', zehn: '10', elf: '11', zwölf: '12' };
const EINHEITEN = [
  ['Stunden', /^(stunden?|std|h)(?![a-zäöüß])/], ['Tage', /^(urlaubstagen?|arbeitstagen?|werktagen?|tagen?|tag|t)(?![a-zäöüß])/],
  ['Wochen', /^wochen?(?![a-zäöüß])/], ['Monate', /^(monat|monats[a-zäöüß]*|monaten?)(?![a-zäöüß])/], ['Jahre', /^jahr(e|en)?(?![a-zäöüß])/],
  ['Euro', /^(€|euro|eur)/], ['Prozent', /^(%|prozent)/], ['Kilometer', /^(km|kilometer)(?![a-zäöüß])/], ['Minuten', /^(minuten?|min)(?![a-zäöüß])/],
];

/** Alle Zahlen eines Textes mit Einheit: „35 Stunden“ → { roh:'35', wert:'35', einheit:'Stunden' }. */
export function zahlenAus(text) {
  const s = String(text || '').toLowerCase().normalize('NFC')
    .replace(/½/g, ' 1/2 ').replace(/¼/g, ' 1/4 ').replace(/¾/g, ' 3/4 ')
    .replace(/(^|[^a-zäöüß])halb(e|er|es|en)(?![a-zäöüß])/g, '$1 1/2 ')
    .replace(/(^|[^a-zäöüß])(zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf)(?![a-zäöüß])/g, (_, v, w) => `${v}${ZAHLWORT[w]}`);
  const out = [];
  for (const m of s.matchAll(/\d+\/\d+|\d+(?:[.,]\d+)*/g)) {
    const wert = m[0].replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(/,(0+|-+)$/, '');
    const danach = s.slice(m.index + m[0].length).replace(/^[\s\-–‑]+/, '');
    const davor = s.slice(0, m.index).trimEnd();
    const einheit = (EINHEITEN.find(([, re]) => re.test(danach)) || [])[0] || (/€$/.test(davor) ? 'Euro' : null);
    out.push({ roh: m[0], wert, einheit });
  }
  return out;
}

/** Faktenliste der Stelle. Nur Felder mit Stellenangaben, keine Telefonnummern oder PLZ. */
export function faktenliste(job) {
  const fd = job?.formdata_komplett || {};
  const roh = [
    ['Stelle', job?.stelle], ['Ort', job?.region], ['Gehalt', job?.gehalt], ['Gehalt', fd.gehalt],
    ['Arbeitszeit', job?.arbeitszeit], ['Arbeitszeit', job?.arbeitszeiten], ['Arbeitszeit', fd.arbeitszeit],
    ...[].concat(job?.benefits || []).map(b => ['Benefit', b]), ...[].concat(fd.benefits || []).map(b => ['Benefit', b]),
    ['Benefit', [].concat(fd.benefits_zusatz || []).join(', ')],
    ['Besonderheiten', job?.besonderheiten], ['Unterschied', fd.unterschied], ['Kultur', fd.unternehmenskultur],
    ['Aufgaben', fd.aufgaben], ['Erfahrung', fd.berufserfahrung], ['Team', fd.mitarbeiter_anzahl],
  ];
  const gesehen = new Set();
  return roh.map(([quelle, text]) => ({ quelle, text: String(text || '').trim() }))
    .filter(f => f.text && !gesehen.has(f.text) && gesehen.add(f.text));
}

/** Zahlen in den Texten, die nicht (mit gleicher Einheit) in den Fakten stehen. */
export function pruefeZahlen(texte, fakten) {
  const belegt = new Map();
  for (const f of fakten) for (const z of zahlenAus(f.text)) belegt.set(z.wert, (belegt.get(z.wert) || new Set()).add(z.einheit));
  const punkte = [];
  for (const text of texte) {
    for (const z of zahlenAus(text)) {
      const e = belegt.get(z.wert);
      if (!e) punkte.push({ art: 'zahl', text, meldung: `Zahl „${z.roh}“ steht nicht in den Stellenangaben.` });
      else if (z.einheit && !e.has(z.einheit) && !e.has(null)) {
        punkte.push({ art: 'zahl', text, meldung: `„${z.roh} ${z.einheit}“ steht nicht in den Stellenangaben (dort: ${z.roh} ${[...e].join(' / ')}).` });
      }
    }
  }
  return punkte;
}

const kompakt = s => String(s || '').normalize('NFC').replace(/½/g, '1/2').replace(/[\s\u00ad]+/g, '').replace(/[–—‑−]/g, '-').replace(/[^\p{L}\p{N}.,:;!?%€/()&+-]/gu, '');

/**
 * Prüft die aus dem fertigen Bild gelesenen Texte.
 * @param {{gelesen:Array<{text:string,oben?:number}>, soll:string[], fuss:string[], fakten:Array, obenFrei?:number}} p
 *   obenFrei = Anteil der Höhe, der oben textfrei sein muss (Story-Schutzzone)
 */
export function pruefeBildtexte({ gelesen, soll, fuss = [], fakten, obenFrei = 0, logoImMotiv = false }) {
  const fussK = kompakt(fuss.join(''));
  // Symbole ohne Buchstaben/Ziffern (Pfeil, Warnzeichen) sind kein Text. Ein Wort, das auch in
  // der Fußzeile steht (z. B. der Ort), zählt für „vorhanden“, gilt aber nie als Zusatztext.
  const lesbar = gelesen.filter(t => /[\p{L}\p{N}]/u.test(t.text));
  const inhalt = lesbar.filter(t => !fussK.includes(kompakt(t.text)));
  const istK = kompakt(lesbar.map(t => t.text).join(''));
  const sollK = kompakt(soll.join(''));
  const punkte = pruefeZahlen(inhalt.map(t => t.text), fakten);
  for (const s of soll) if (kompakt(s) && !istK.includes(kompakt(s))) punkte.push({ art: 'text', text: s, meldung: `Text fehlt oder ist falsch geschrieben: „${s}“.` });
  for (const t of inhalt) if (!sollK.includes(kompakt(t.text))) punkte.push({ art: 'text', text: t.text, meldung: `Nicht bestellter Text im Bild: „${t.text}“.` });
  for (const t of inhalt) if (t.schriftfehler) punkte.push({ art: 'schrift', text: t.text, meldung: `Schrift in „${t.text}“ wirkt beschädigt.` });
  if (logoImMotiv) punkte.push({ art: 'logo', meldung: 'Im Motiv ist noch ein Firmenlogo zu sehen (zusätzlich zur Fußzeile).' });
  if (obenFrei) for (const t of inhalt) if (typeof t.oben === 'number' && t.oben / 100 < obenFrei - 0.01) punkte.push({ art: 'schutzzone', text: t.text, meldung: `„${t.text}“ ragt in die obere Schutzzone.` });
  return { status: punkte.length ? 'rot' : 'ok', punkte, gelesen: gelesen.map(t => t.text) };
}

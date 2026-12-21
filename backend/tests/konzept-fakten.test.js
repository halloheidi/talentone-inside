import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zahlenAus, faktenliste, pruefeZahlen, pruefeBildtexte } from '../konzept-fakten.js';

const job = { stelle: 'Mechatroniker', benefits: ['4-Tage-Woche', '35 Stunden Normalarbeitszeit', '24 Urlaubstage (6 Wochen bei 4-Tage-Woche)', 'Urlaubs- und Weihnachtsgeld (jeweils ½ Monatslohn)'], formdata_komplett: { telefon: '0202/258637-18' } };
const fakten = faktenliste(job);
const rot = (...t) => pruefeZahlen(t, fakten).length;

test('Zahlen mit Einheit, Zahlwörter, Brüche, Tausenderpunkt', () => {
  assert.deepEqual(zahlenAus('35 Stunden an vier Tagen'), [{ roh: '35', wert: '35', einheit: 'Stunden' }, { roh: '4', wert: '4', einheit: 'Tage' }]);
  assert.deepEqual(zahlenAus('5T-40H').map(z => z.wert + z.einheit), ['5Tage', '40Stunden']);
  assert.equal(zahlenAus('½ Monatslohn')[0].wert, '1/2');
  assert.deepEqual(zahlenAus('3.500 €')[0], { roh: '3.500', wert: '3500', einheit: 'Euro' });
  assert.deepEqual(zahlenAus('Werkzeug (m/w/d) achtsam'), []);
});
test('belegte Zahlen sind ok', () => {
  assert.equal(rot('35 Stunden. 4 Tage. 6 Wochen Urlaub.', '4 pro Woche', '½ Monatslohn', 'sechs Wochen', '24 Urlaubstage'), 0);
});
test('unbelegte Zahl, falsche Einheit und Telefonnummer sind rot', () => {
  assert.equal(rot('36 Stunden'), 1);
  assert.equal(rot('35 Tage Urlaub'), 1);
  assert.equal(rot('5T-40H'), 2);
  assert.equal(rot('0202'), 1);
});
test('Bildtexte: Soll getroffen, Umbruch egal, Fußzeile zählt nicht', () => {
  const p = pruefeBildtexte({ gelesen: ['Wann wurde dein', 'Arbeitsvertrag', 'Mechatroniker (m/w/d)', 'Bruch · Wuppertal'].map(text => ({ text })), soll: ['Wann wurde dein Arbeitsvertrag'], fuss: ['Mechatroniker (m/w/d)', 'Bruch · Wuppertal · Jetzt bewerben'], fakten });
  assert.equal(p.status, 'ok');
});
test('Bildtexte: Tippfehler, Zusatztext und Schutzzone sind rot', () => {
  const p = pruefeBildtexte({ gelesen: [{ text: 'Arbeitsvertarg', oben: 5 }], soll: ['Arbeitsvertrag'], fakten, obenFrei: 0.13 });
  assert.equal(p.status, 'rot');
  assert.deepEqual(p.punkte.map(x => x.art), ['text', 'text', 'schutzzone']);
});
test('Bildtexte: Ort steht im Bild und in der Fußzeile, Symbole zählen nicht', () => {
  const p = pruefeBildtexte({ gelesen: ['Standort', 'Wuppertal', '↗', '!', 'Bruch · Wuppertal'].map(text => ({ text })), soll: ['Standort', 'Wuppertal'], fuss: ['Bruch · Wuppertal'], fakten });
  assert.deepEqual(p.punkte, []);
});

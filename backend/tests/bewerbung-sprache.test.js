import { test } from 'node:test';
import assert from 'node:assert/strict';
import { erkenneSprache } from '../bewerbung-sprache.js';

const PL = [
  { frage_text: 'Zgłaszacie się jako para?', antwort: 'Nie, zgłaszam się sam(a)' },
  { frage_text: 'Jakie macie doświadczenie z końmi?', antwort: 'Trochę doświadczenia' },
  { frage_text: 'Od kiedy możecie zacząć?', antwort: 'Od zaraz' },
  { frage_text: 'Wohnort', antwort: 'Polska' },
  { frage_text: 'Datenschutz', antwort: 'true' },
];
const DE = [
  { frage_text: 'Bewerbt ihr euch als Paar?', antwort: 'Nein, ich bewerbe mich allein' },
  { frage_text: 'Wie viel Erfahrung habt ihr mit Pferden?', antwort: 'Viel, wir sind sicher im Umgang' },
  { frage_text: 'Ab wann könntet ihr starten?', antwort: 'Sofort' },
  { frage_text: 'Wohnort', antwort: 'Wesel' },
];

test('polnisches Formular wird als pl erkannt (trotz deutscher Meta-Felder)', () => {
  assert.equal(erkenneSprache(PL), 'pl');
});
test('deutsches Formular wird als de erkannt', () => {
  assert.equal(erkenneSprache(DE), 'de');
});
test('deutsches Formular mit fremdsprachigem Freitext bleibt de (Fragen entscheiden)', () => {
  assert.equal(erkenneSprache([...DE, { frage_text: 'Nachricht an uns', antwort: 'Dzień dobry, jestem elektrykiem i mam duże doświadczenie w pracy' }]), 'de');
});
test('ohne verwertbaren Text: keine Aussage', () => {
  assert.equal(erkenneSprache([{ frage_text: 'Datenschutz', antwort: 'true' }]), null);
  assert.equal(erkenneSprache([]), null);
});
test('Fragen ohne Aussage → Freitext entscheidet', () => {
  assert.equal(erkenneSprache([{ frage_text: 'Nachricht', antwort: 'Dzień dobry, jestem elektrykiem i mam duże doświadczenie w pracy, nie mówię po niemiecku' }]), 'pl');
});

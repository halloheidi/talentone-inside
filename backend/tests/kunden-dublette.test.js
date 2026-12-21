import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normFirma, firmenDomain, findeBestandskunde } from '../kunden-dublette.js';

const k = (id, firmenname, email = null, rest = {}) => ({ id, firmenname, email, ...rest });
const pruef = (neu, ...kunden) => { const t = findeBestandskunde(neu, kunden); return t && `${t.stufe}:${t.kunde.id}`; };

test('normFirma: Rechtsform, Groß/Klein, Umlaute, Satzzeichen', () => {
  assert.equal(normFirma('Opheiden GMBH'), normFirma('Opheiden GmbH'));
  assert.equal(normFirma('HÖPTNER STRASSEN- UND TIEFBAU GmbH'), normFirma('Höptner Straßen- und Tiefbau GmbH'));
  assert.equal(normFirma('W. Daume GmbH & Co.KG'), normFirma('W. Daume'));
  assert.equal(normFirma('Ahlers e.K.'), 'ahlers');
  assert.equal(normFirma('Muster UG (haftungsbeschränkt)'), 'muster');
  assert.notEqual(normFirma('Testannahme Monteur (TEST)'), normFirma('Testannahme Multi (TEST)'));
});
test('firmenDomain: Mail, Website, Freemailer', () => {
  assert.equal(firmenDomain('A@Opheiden.de'), 'opheiden.de');
  assert.equal(firmenDomain('https://www.opheiden.de/kontakt'), 'opheiden.de');
  assert.equal(firmenDomain('http:dahlhausengmbh.de'), 'dahlhausengmbh.de');
  assert.equal(firmenDomain('x@gmx.de'), null);
  assert.equal(firmenDomain(''), null);
});
test('Opheiden: ohne E-Mail, nur Schreibweise anders → bestehender Kunde', () => {
  assert.equal(pruef({ firmenname: 'Opheiden GmbH', emails: [], plz: '41812' }, k('o', 'Opheiden GMBH', 'fva@opheiden.de')), 'sicher:o');
});
test('gleiche Domain und ähnlicher Name → bestehender Kunde', () => {
  assert.equal(pruef({ firmenname: 'Peters KFZ GmbH', emails: ['a@peters-kfz.de'] }, k('p', 'Boschdienst Kfz-Peters', 'b@peters-kfz.de')), 'sicher:p');
});
test('Unsicherheit: gleiche Domain/anderer Name, Widersprüche, archiviert, mehrdeutig, ähnlicher Name', () => {
  assert.equal(pruef({ firmenname: 'Kermi GmbH', emails: ['a@kermi.de'] }, k('c', 'Clivet GmbH', 'b@kermi.de')), 'unsicher:c');
  assert.equal(pruef({ firmenname: 'Richter GmbH', emails: ['a@richter-bau.de'] }, k('r', 'Richter GmbH', 'b@richter-online.de')), 'unsicher:r');
  assert.equal(pruef({ firmenname: 'Richter GmbH', emails: [], plz: '10115' }, k('r', 'Richter GmbH', null, { plz: '80331' })), 'unsicher:r');
  assert.equal(pruef({ firmenname: 'Alt GmbH' }, k('a', 'Alt', null, { archiviert: true })), 'unsicher:a');
  assert.equal(pruef({ firmenname: 'Sina GmbH' }, k('1', 'Sina'), k('2', 'SINA GmbH')), 'unsicher:1');
  assert.equal(pruef({ firmenname: 'Wombacher Haustechnische GmbH' }, k('w', 'Wombacher')), 'unsicher:w');
});
test('aktiver Kunde gewinnt gegen archivierten gleichen Namens', () => {
  assert.equal(pruef({ firmenname: 'Wilhelm GmbH Baudekoration' }, k('alt', 'Wilhelm GmbH Baudekoration', null, { archiviert: true }), k('neu', 'Wilhelm GmbH Baudekoration')), 'sicher:neu');
});
test('gleicher Close-Lead, Schrägstrich egal', () => {
  assert.equal(pruef({ firmenname: 'X', closeLeadId: 'lead_1' }, k('l', 'Y', null, { close_lead_id: 'lead_1/' })), 'sicher:l');
});
test('kein Treffer: Freemailer, Allerweltswort, leerer Name', () => {
  assert.equal(pruef({ firmenname: 'Neu GmbH', emails: ['a@freenet.de'] }, k('s', 'Schwarz Heizungsbau', 'b@freenet.de')), null);
  assert.equal(pruef({ firmenname: 'Müller Tiefbau GmbH' }, k('t', 'Rode Tiefbau GmbH')), null);
  assert.equal(pruef({ firmenname: '' }, k('n', null)), null);
});

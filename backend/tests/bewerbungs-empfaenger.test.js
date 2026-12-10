// Empfänger-Resolver für Bewerbungs-Mails (rein lokal, kein DB-/Mail-Call).
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ||= 'http://localhost:1';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test';
const { parseEmpfaenger, bewerbungsEmpfaenger, ladeVollstaendigenJob } = await import('../bewerbungs-empfaenger.js');

test('Semikolon und Komma als Trenner, Leerzeichen egal', () => {
  assert.deepEqual(parseEmpfaenger('mbruch@bruch-kaelte.de; cfreermann@bruch-kaelte.de'),
    ['mbruch@bruch-kaelte.de', 'cfreermann@bruch-kaelte.de']);
  assert.deepEqual(parseEmpfaenger('a@x.de,b@x.de ;c@x.de'), ['a@x.de', 'b@x.de', 'c@x.de']);
});

test('ungültige Einträge raus, Dubletten (Groß/Klein) raus', () => {
  assert.deepEqual(parseEmpfaenger('jessica.buchmueller.de, A@x.de; a@x.de;;'), ['A@x.de']);
  assert.deepEqual(parseEmpfaenger(null), []);
});

test('Stelle vor Kunde, Kunde als Rückfall', () => {
  const kunde = { email: 'chef@firma.de' };
  assert.deepEqual(bewerbungsEmpfaenger({ bewerbung_email: 'a@x.de; b@x.de' }, kunde), ['a@x.de', 'b@x.de']);
  assert.deepEqual(bewerbungsEmpfaenger({ bewerbung_email: '  ' }, kunde), ['chef@firma.de']);
  assert.deepEqual(bewerbungsEmpfaenger({ bewerbung_email: 'kaputt' }, kunde), ['chef@firma.de']);
  assert.deepEqual(bewerbungsEmpfaenger(null, null), []);
});

test('vollständige Stelle wird nicht nachgeladen', async () => {
  const job = { id: 'x', bewerbung_email: null };
  assert.equal(await ladeVollstaendigenJob(job), job);
  assert.equal(await ladeVollstaendigenJob(null), null);
});

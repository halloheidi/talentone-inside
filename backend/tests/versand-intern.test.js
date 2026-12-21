// Interner Versand = Testmail: keine Review-Runde, kein Status, eigener Verlaufstyp.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
process.env.SUPABASE_URL = 'http://127.0.0.1:1';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
process.env.RESEND_API_KEY = 'test';
delete process.env.CLOSE_API_KEY;
const { supabase } = await import('../supabase.js');
const { istInternerVersand } = await import('../versand-intern.js');
const { versandEvent } = await import('../aktivitaet.js');
const router = (await import('../routes/exports.js')).default;

let kunde, schreib, mails;
supabase.from = (tab) => {
  let op = 'select', werte;
  const daten = { talentone_jobs: { id: 'j1', kunde_id: 'k1', stelle: 'Monteur', review_token: null }, talentone_kunden: kunde };
  const q = new Proxy({}, { get: (_, k) => {
    if (k === 'then') return (ok, nok) => Promise.resolve().then(() => {
      if (op !== 'select') { schreib.push({ tab, op, werte }); return { data: null, error: null }; }
      return { data: daten[tab] ?? (['talentone_creatives', 'talentone_adcopies'].includes(tab) ? [] : null), error: null };
    }).then(ok, nok);
    return (v) => { if (['insert', 'update', 'upsert'].includes(k)) { op = k; werte = v; } return q; };
  } });
  return q;
};
const echtesFetch = globalThis.fetch;
globalThis.fetch = async (url, o) => {
  if (String(url).startsWith('http://127.0.0.1')) return echtesFetch(url, o);
  if (!String(url).includes('resend.com')) return new Response('{}', { status: 200 });
  mails.push(JSON.parse(o.body)); return new Response('{"id":"x"}', { status: 200 });
};
const app = express().use(express.json()).use(router);
const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
after(() => server.close());
async function sende(pfad, to, k = {}) {
  kunde = { id: 'k1', firmenname: 'Muster GmbH', email: 'kunde@muster.de', ...k }; schreib = []; mails = [];
  const r = await fetch(`http://127.0.0.1:${server.address().port}/jobs/j1/export/${pfad}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, betreff: 'Entwürfe', creative_ids: [], adcopy_ids: [] }) });
  return { status: r.status, body: await r.json() };
}

test('interne Empfänger erkennen', () => {
  for (const a of ['info@nowagwirth.de', 'Info <INFO@talent-one.de>', 'a@nowagwirth.de; b@talent-one.de', 'johannes.wirth@me.com']) assert.equal(istInternerVersand(a), true, a);
  for (const a of ['kunde@muster.de', 'info@nowagwirth.de, kunde@muster.de', 'x@nowagwirth.de.evil.com', 'x@sub-nowagwirth.de', '', null]) assert.equal(istInternerVersand(a), false, String(a));
  assert.equal(istInternerVersand('kunde@muster.de', { firmenname: 'Testbetrieb Wirth (TEST)' }), true);
});
for (const pfad of ['email', 'kampagne-update']) {
  test(`${pfad} an intern: nur Testmail im Verlauf`, async () => {
    const r = await sende(pfad, 'info@nowagwirth.de');
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.testmail, true);
    assert.equal(mails.length, 1); assert.match(mails[0].subject, /^\[TEST\]/);
    assert.deepEqual(schreib.map(s => [s.tab, s.op, s.werte.typ]), [['talentone_versand', 'insert', 'testmail_intern']]);
  });
  test(`${pfad} an Kunden: Review-Runde und Versand wie bisher`, async () => {
    const r = await sende(pfad, 'kunde@muster.de, info@nowagwirth.de');
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.testmail, undefined);
    assert.ok(schreib.some(s => s.tab === 'talentone_reviews' && s.op === 'insert'));
    assert.equal(schreib.find(s => s.tab === 'talentone_versand').werte.typ, pfad === 'email' ? 'entwurf_runde_1' : 'update_runde_1');
  });
}
test('Reminder an intern zählt nicht als Kunden-Erinnerung', async () => {
  assert.equal((await sende('entwurf-reminder', 'info@nowagwirth.de')).status, 200);
  assert.deepEqual(schreib.map(s => s.werte.typ), ['testmail_intern']);
});
test('Verlauf: Titel je Typ, Unbekanntes heißt nie „Entwürfe verschickt“', () => {
  const titel = typ => versandEvent({ id: 1, typ }).titel;
  assert.equal(titel('testmail_intern'), 'Testmail intern');
  assert.equal(titel('creative_auftrag'), 'Creative-Auftrag intern verschickt');
  assert.equal(titel('entwurf_runde_2'), 'Entwürfe verschickt (Runde 2)');
  assert.equal(titel('update_resend_1'), 'Kampagnen-Update erneut verschickt (Update 1)');
  assert.equal(titel('irgendwas'), 'Versand an Kunden');
});

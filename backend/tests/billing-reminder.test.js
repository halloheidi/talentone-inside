// Zahlungserinnerung: Sperrfrist hängt am Erinnerungsdatum, nicht am Rechnungsabgleich.
import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
process.env.SUPABASE_URL = 'http://127.0.0.1:1';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
process.env.RESEND_API_KEY = 'test';
const { supabase } = await import('../supabase.js');
const { runReminderRound } = await import('../billing-reminder.js');

let freigabe, rechnung, mails, mailOk, markFehler;
const TAG = 86400000;
beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-11T08:10:00Z') });
  freigabe = 'rechnungserinnerung'; mails = 0; mailOk = true; markFehler = null;
  // last_synced_at ist immer frisch, wie im Betrieb (Abgleich alle 15 Minuten)
  rechnung = { id: 'rechnung-1', status: 'sent', due_date: '2026-07-14', brand: 'talentone',
    amount_gross: 100, last_synced_at: new Date().toISOString(), reminder_sent_at: null };
});
globalThis.fetch = async (url) => {
  assert.match(String(url), /resend/);
  mails++;
  return new Response(JSON.stringify(mailOk ? { id: 'm' } : { message: 'kaputt' }), { status: mailOk ? 200 : 500, headers: { 'Content-Type': 'application/json' } });
};
supabase.from = (tab) => {
  let patch = null, filter = null;
  const q = {
    select: () => q, in: () => q, lt: () => q, eq: () => q,
    or: (f) => { filter = f; return q; },
    update: (p) => { patch = p; return q; },
    maybeSingle: async () => ({ error: null, data:
      tab === 'talentone_settings' ? { wert: freigabe }
      : tab === 'talentone_offers' ? { customer_snapshot: { email: 'kunde@example.com' } }
      : tab === 'talentone_offer_templates' ? { text: 'Rechnung {{RECHNUNGSNUMMER}}' } : null }),
    then: (ok, nok) => Promise.resolve().then(() => {
      if (patch) {
        if (markFehler) return { error: { message: markFehler } };
        Object.assign(rechnung, patch); return { error: null };
      }
      const [, feld, grenze] = filter.match(/^(\w+)\.is\.null,\w+\.lt\.(.+)$/);
      const faellig = !rechnung[feld] || new Date(rechnung[feld]) < new Date(grenze);
      return { data: faellig ? [{ ...rechnung }] : [], error: null };
    }).then(ok, nok),
  };
  return q;
};

test('sendet trotz frischem Abgleich, dann 5 Tage Ruhe', async () => {
  assert.equal((await runReminderRound()).sent, 1);
  assert.ok(rechnung.reminder_sent_at);
  mock.timers.tick(4 * TAG);
  assert.equal((await runReminderRound()).checked, 0);
  mock.timers.tick(TAG + 1000);
  assert.equal((await runReminderRound()).sent, 1);
  assert.equal(mails, 2);
});

test('ohne Freigabe oder in der Feiertagssperre sendet auch die manuelle Runde nichts', async () => {
  freigabe = 'tagesbericht';
  assert.equal((await runReminderRound()).reason, 'nicht_freigegeben');
  freigabe = 'rechnungserinnerung';
  mock.timers.setTime(+new Date('2027-01-05T08:10:00Z'));
  assert.equal((await runReminderRound()).reason, 'feiertagssperre');
  assert.equal(mails, 0);
});

test('Mailfehler gibt die Sperre wieder frei, Datenbankfehler verhindert den Versand', async () => {
  mailOk = false;
  assert.equal((await runReminderRound()).sent, 0);
  assert.equal(rechnung.reminder_sent_at, null);
  mails = 0; mailOk = true; markFehler = 'kaputt';
  assert.equal((await runReminderRound()).sent, 0);
  assert.equal(mails, 0);
});

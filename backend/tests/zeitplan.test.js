// Zeitprüfung der Zeitpläne: Berliner Stunde (Mitternacht, Sommerzeit) und Freigabe je Lauf.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
process.env.SUPABASE_URL = 'http://127.0.0.1:1';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
const { supabase } = await import('../supabase.js');
const { berlinZeit, imZeitfenster, sollStarten, feiertagssperre, ZEITPLAENE, FREIGABE_SETTING } = await import('../zeitplan.js');

let werte, dbFehler;
beforeEach(() => { werte = {}; dbFehler = null; });
supabase.from = (tab) => {
  assert.equal(tab, 'talentone_settings');
  let schluessel;
  const q = {
    select: () => q,
    eq: (_s, v) => { schluessel = v; return q; },
    maybeSingle: async () => dbFehler ? { data: null, error: { message: dbFehler } }
      : { data: schluessel in werte ? { wert: werte[schluessel] } : null, error: null },
    upsert: async (r) => { werte[r.schluessel] = r.wert; return { error: null }; },
  };
  return q;
};
const d = (iso) => new Date(iso);

test('Mitternacht ist Stunde 0 des neuen Tages', () => {
  assert.deepEqual(berlinZeit(d('2026-12-21T23:02:00Z')), { stunde: 0, minute: 2, wochentag: 'Tue', tag: '2026-12-22' });
  assert.deepEqual(berlinZeit(d('2026-07-01T21:59:00Z')), { stunde: 23, minute: 59, wochentag: 'Wed', tag: '2026-07-01' });
});

test('Winter- und Sommerzeit samt Umstellung', () => {
  assert.equal(berlinZeit(d('2026-12-21T08:00:00Z')).stunde, 9);
  assert.equal(berlinZeit(d('2026-07-01T07:00:00Z')).stunde, 9);
  // 29.03.2026: 01:59 → 03:00 (die Stunde 2 entfällt), 25.10.2026: Stunde 2 kommt doppelt
  assert.equal(berlinZeit(d('2026-03-29T00:59:00Z')).stunde, 1);
  assert.equal(berlinZeit(d('2026-03-29T01:00:00Z')).stunde, 3);
  assert.equal(berlinZeit(d('2026-10-25T00:30:00Z')).stunde, 2);
  assert.equal(berlinZeit(d('2026-10-25T01:30:00Z')).stunde, 2);
});

test('jeder Zeitplan trifft bei Stundentakt genau einmal je Tag bzw. Woche', () => {
  for (const start of ['2026-03-23T00:47:00Z', '2026-10-19T00:47:00Z', '2026-12-21T00:47:00Z']) {
    for (const [name, plan] of Object.entries(ZEITPLAENE)) {
      let n = 0;
      for (let h = 0; h < 7 * 24; h++) if (imZeitfenster(plan, new Date(+d(start) + h * 3600000))) n++;
      assert.equal(n, (plan.monatstag || plan.wochentag) ? 1 : 7, `${name} ab ${start}`);
    }
  }
});

test('ohne Freigabe startet nichts, auch bei Datenbankfehler', async () => {
  const neun = d('2026-12-21T08:10:00Z');
  assert.equal(await sollStarten('golive_erinnerung', neun), false);
  werte[FREIGABE_SETTING] = 'tagesbericht, meta_sync';
  assert.equal(await sollStarten('golive_erinnerung', neun), false);
  werte[FREIGABE_SETTING] = 'golive_erinnerung';
  dbFehler = 'nicht erreichbar';
  assert.equal(await sollStarten('golive_erinnerung', neun), false);
});

test('mit Freigabe: nur im Zeitfenster und nur einmal je Tag, auch nach Neustart', async () => {
  werte[FREIGABE_SETTING] = 'tagesbericht, golive_erinnerung';
  assert.equal(await sollStarten('golive_erinnerung', d('2026-12-21T07:59:00Z')), false);
  assert.equal(await sollStarten('golive_erinnerung', d('2026-12-21T08:10:00Z')), true);
  assert.equal(await sollStarten('golive_erinnerung', d('2026-12-21T08:50:00Z')), false);
  assert.equal(await sollStarten('golive_erinnerung', d('2026-12-22T08:10:00Z')), true);
});

test('Wochenbericht erst ab 07:30 am Montag', async () => {
  werte[FREIGABE_SETTING] = 'wochenbericht';
  assert.equal(await sollStarten('wochenbericht', d('2026-12-21T06:15:00Z')), false);
  assert.equal(await sollStarten('wochenbericht', d('2026-12-22T06:35:00Z')), false);
  assert.equal(await sollStarten('wochenbericht', d('2026-12-21T06:35:00Z')), true);
});

test('kein Backend-Modul nutzt mehr die alte Stundenprüfung, jeder Zeitplan hat genau einen Nutzer', () => {
  const dir = new URL('../', import.meta.url);
  const quellen = readdirSync(dir).filter(f => f.endsWith('.js') && f !== 'zeitplan.js')
    .map(f => [f, readFileSync(new URL(f, dir), 'utf8')]);
  for (const [f, s] of quellen) assert.doesNotMatch(s, /Number\([^;\n]*toLocaleString\('de-DE', \{ hour/, f);
  for (const [name, plan] of Object.entries(ZEITPLAENE)) {
    const aufruf = plan.ohneFreigabe ? 'protokolliereLauf' : 'starteLauf';
    assert.equal(quellen.filter(([, s]) => s.includes(`${aufruf}('${name}'`)).length, 1, name);
  }
});

test('Feiertagssperre: 23.12. bis einschließlich 06.01. in Berliner Zeit', () => {
  assert.equal(feiertagssperre(d('2026-12-22T22:59:00Z')), false);
  assert.equal(feiertagssperre(d('2026-12-22T23:00:00Z')), true);
  assert.equal(feiertagssperre(d('2027-01-01T12:00:00Z')), true);
  assert.equal(feiertagssperre(d('2027-01-06T22:59:00Z')), true);
  assert.equal(feiertagssperre(d('2027-01-06T23:00:00Z')), false);
});

test('Feiertagssperre hält freigegebene Kundenmails auf, interne laufen weiter', async () => {
  werte[FREIGABE_SETTING] = 'kunden_feedback, rechnungserinnerung, golive_erinnerung';
  assert.equal(await sollStarten('kunden_feedback', d('2026-12-25T09:10:00Z')), false);
  assert.equal(await sollStarten('rechnungserinnerung', d('2026-12-28T08:10:00Z')), false);
  assert.equal(await sollStarten('golive_erinnerung', d('2026-12-28T08:10:00Z')), true);
  assert.equal(await sollStarten('rechnungserinnerung', d('2027-01-07T08:10:00Z')), true);
  assert.equal(await sollStarten('kunden_feedback', d('2027-01-08T09:10:00Z')), true);
});

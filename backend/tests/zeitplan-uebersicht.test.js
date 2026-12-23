// Zeitplan-Übersicht: Ausfälle müssen auffallen, Sperren und Freigaben dürfen nicht falsch alarmieren.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
process.env.SUPABASE_URL = 'http://127.0.0.1:1';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
const { supabase } = await import('../supabase.js');
const { protokolliereLauf, starteLauf, fehlerImErgebnis, ZEITPLAENE, ERGEBNIS_PREFIX, FREIGABE_SETTING } = await import('../zeitplan.js');
const { bewerteZeitplaene, renderZeitplanZeile, sollText, ladeZeitplanUebersicht } = await import('../zeitplan-uebersicht.js');

const d = (iso) => new Date(iso);
const lauf = (iso, mehr = {}) => JSON.stringify({ start: d(iso).toISOString(), ende: d(iso).toISOString(), ok: true, fehler: null, letzter_ok: d(iso).toISOString(), ...mehr });
// Nur diese Läufe sind frei, der Wächter lief immer.
function lage(frei, laeufe, jetzt) {
  const s = { [FREIGABE_SETTING]: frei, [ERGEBNIS_PREFIX + 'liegenbleiber']: lauf(new Date(+d(jetzt) - 23 * 3600000).toISOString()) };
  for (const [n, w] of Object.entries(laeufe)) s[ERGEBNIS_PREFIX + n] = w;
  const u = bewerteZeitplaene(s, d(jetzt));
  return { ...u, z: Object.fromEntries(u.items.map(i => [i.name, i])) };
}

test('Soll-Texte und jeder Zeitplan ist enthalten', () => {
  assert.equal(sollText(ZEITPLAENE.wochenbericht), 'montags 07:30');
  assert.equal(sollText(ZEITPLAENE.meta_sync), 'täglich 05:00');
  assert.equal(sollText(ZEITPLAENE.monatsrechnungen), 'am 25. des Monats 06:00');
  assert.equal(lage('', {}, '2026-12-22T10:00:00Z').items.length, Object.keys(ZEITPLAENE).length);
});

test('alles gelaufen: n von n, nichts rot', () => {
  const u = lage('meta_sync@2026-12-01, golive_erinnerung@2026-12-01', { meta_sync: lauf('2026-12-22T04:18Z'), golive_erinnerung: lauf('2026-12-21T08:16Z') }, '2026-12-22T06:17Z');
  assert.deepEqual([u.gelaufen, u.soll, u.ausgefallen.length], [3, 3, 0]);
  assert.ok(u.items.every(i => !i.rot));
});

test('täglicher Lauf fehlt: sofort im Bericht, rot nach zwei Intervallen', () => {
  const nach1 = lage('meta_sync@2026-12-01', { meta_sync: lauf('2026-12-21T04:18Z') }, '2026-12-22T06:17Z');
  assert.equal(nach1.z.meta_sync.ausfall, 'nicht gestartet');
  assert.equal(nach1.z.meta_sync.rot, false);
  assert.deepEqual([nach1.gelaufen, nach1.soll], [1, 2]);
  assert.equal(lage('meta_sync', { meta_sync: lauf('2026-12-21T04:18Z') }, '2026-12-23T04:17Z').z.meta_sync.rot, false);
  assert.equal(lage('meta_sync', { meta_sync: lauf('2026-12-21T04:18Z') }, '2026-12-23T04:19Z').z.meta_sync.rot, true);
});

test('der Fall seit Juli: frei, aber noch nie gelaufen, ist rot und im Bericht', () => {
  const u = lage('tagesbericht@2026-07-13', {}, '2026-12-22T09:00Z');
  assert.equal(u.z.tagesbericht.rot, true);
  assert.equal(u.ausgefallen[0].name, 'tagesbericht');
  assert.equal(lage('tagesbericht', {}, '2026-12-22T09:00Z').z.tagesbericht.rot, true, 'ohne Datum lieber zu laut');
});

test('Absturz und Abbruch gelten als Ausfall, obwohl der Lauf startete', () => {
  const alt = d('2026-12-21T06:17Z').toISOString();
  const kaputt = lage('tagesbericht', { tagesbericht: lauf('2026-12-22T06:17Z', { ok: false, fehler: 'Datenbank: kaputt', letzter_ok: alt }) }, '2026-12-22T09:00Z');
  assert.equal(kaputt.z.tagesbericht.ausfall, 'Datenbank: kaputt');
  const haengt = lage('tagesbericht', { tagesbericht: JSON.stringify({ start: '2026-12-22T06:17:00.000Z', letzter_ok: alt }) }, '2026-12-22T09:00Z');
  assert.equal(haengt.z.tagesbericht.ausfall, 'gestartet, aber nicht beendet');
});

test('der Tagesbericht meldet sich während des eigenen Laufs nicht als ausgefallen', () => {
  const u = lage('tagesbericht', { tagesbericht: JSON.stringify({ start: '2026-12-23T06:17:00.000Z', letzter_ok: '2026-12-22T06:17:00.000Z' }) }, '2026-12-23T06:17:05Z');
  assert.equal(u.z.tagesbericht.ausfall, null);
  assert.equal(u.z.tagesbericht.laeuft, true);
});

test('Wochenlauf: nur am Tag danach gezählt, verpasst bleibt er bis zum Nachholen, rot nach 14 Tagen', () => {
  const ok = { wochenbericht: lauf('2026-12-28T06:35Z') };
  assert.equal(lage('wochenbericht@2026-12-21', ok, '2026-12-29T06:17Z').z.wochenbericht.gezaehlt, true);
  assert.equal(lage('wochenbericht@2026-12-21', ok, '2026-12-30T06:17Z').z.wochenbericht.gezaehlt, false);
  const alt = { wochenbericht: lauf('2026-12-21T06:35Z') };
  const mi = lage('wochenbericht', alt, '2026-12-30T06:17Z').z.wochenbericht;
  assert.equal(mi.ausfall, 'nicht gestartet');
  assert.equal(mi.rot, false);
  assert.equal(lage('wochenbericht', alt, '2027-01-04T06:40Z').z.wochenbericht.rot, true);
  // Freigabe am Montag, 21.12.: der erste erwartete Termin ist der 28.12.
  assert.equal(lage('wochenbericht@2026-12-21', {}, '2026-12-27T09:00Z').z.wochenbericht.ausfall, null);
  assert.equal(lage('wochenbericht@2026-12-21', {}, '2026-12-28T09:00Z').z.wochenbericht.ausfall, 'nicht gestartet');
});

test('Feiertagssperre: Status sichtbar, kein Alarm, danach beginnt die Frist neu', () => {
  const r = { rechnungserinnerung: lauf('2026-12-22T08:16Z') };
  const mitten = lage('rechnungserinnerung', r, '2027-01-02T09:00Z').z.rechnungserinnerung;
  assert.deepEqual([mitten.status, mitten.rot, mitten.gezaehlt], ['feiertagssperre', false, false]);
  assert.equal(lage('rechnungserinnerung', r, '2027-01-07T06:17Z').z.rechnungserinnerung.ausfall, null);
  assert.equal(lage('rechnungserinnerung', r, '2027-01-07T06:17Z').z.rechnungserinnerung.rot, false);
  assert.equal(lage('rechnungserinnerung', r, '2027-01-07T10:00Z').z.rechnungserinnerung.ausfall, 'nicht gestartet');
  assert.equal(lage('rechnungserinnerung', r, '2027-01-09T06:00Z').z.rechnungserinnerung.rot, true);
  assert.equal(lage('', r, '2027-01-02T09:00Z').z.rechnungserinnerung.status, 'aus');
});

test('Sommerzeit: der Termin um 3 Uhr stimmt an beiden Umstellungstagen', () => {
  // 29.03.2026 3 Uhr = 01:00Z, 25.10.2026 3 Uhr = 02:00Z
  assert.equal(lage('bestandskunden_sync', { bestandskunden_sync: lauf('2026-03-29T01:01Z') }, '2026-03-29T05:00Z').z.bestandskunden_sync.ausfall, null);
  assert.equal(lage('bestandskunden_sync', { bestandskunden_sync: lauf('2026-10-25T01:59Z') }, '2026-10-25T06:00Z').z.bestandskunden_sync.ausfall, 'nicht gestartet');
  assert.equal(lage('bestandskunden_sync', { bestandskunden_sync: lauf('2026-10-25T02:01Z') }, '2026-10-25T06:00Z').z.bestandskunden_sync.ausfall, null);
});

test('Berichtszeile nennt Anzahl, Namen und Grund', () => {
  const u = lage('meta_sync, golive_erinnerung', { golive_erinnerung: lauf('2026-12-21T08:16Z') }, '2026-12-22T06:17Z');
  const html = renderZeitplanZeile(u);
  assert.match(html, /Zeitpläne: 2 von 3 gelaufen/);
  assert.match(html, /Meta-Zahlen.*täglich 05:00.*nicht gestartet/);
  assert.match(renderZeitplanZeile({ fehler: 'weg' }), /Prüfung nicht möglich/);
  assert.match(renderZeitplanZeile(null), /Prüfung nicht möglich/);
});

test('Fehler im Rückgabewert werden erkannt, „nichts zu tun" nicht', () => {
  for (const ok of [undefined, { sent: 0, results: [] }, { sent: false, reason: 'nichts_faellig' }, { konten: 27, konto_fehler: [1, 2] }, { sent: true }, { aktionen: [{ ergebnis: 'gesendet' }] }, { easybill: { fehler: 0 } }]) assert.equal(fehlerImErgebnis(ok), null);
  for (const schlecht of [{ sent: false }, { skipped: true }, { results: [{ sent: false }] }, { konten: 2, konto_fehler: [1, 2] }, { errors: [{ error: 'x' }] }, { aktionen: [{ ergebnis: 'Fehler: x' }] }, { easybill: { fehler: 3 } }]) assert.ok(fehlerImErgebnis(schlecht), JSON.stringify(schlecht));
});

/* ── Protokoll gegen eine nachgebaute Einstellungstabelle ── */
let werte, dbFehler;
beforeEach(() => { werte = {}; dbFehler = null; });
supabase.from = () => {
  let key, keys;
  const q = {
    select: () => q, eq: (_s, v) => { key = v; return q; }, in: (_s, v) => { keys = v; return q; },
    maybeSingle: async () => dbFehler ? { error: { message: dbFehler } } : { data: key in werte ? { wert: werte[key] } : null, error: null },
    upsert: async (r) => { if (dbFehler) return { error: { message: dbFehler } }; werte[r.schluessel] = r.wert; return { error: null }; },
    then: (ok) => ok(dbFehler ? { data: null, error: { message: dbFehler } } : { data: keys.filter(k => k in werte).map(k => ({ schluessel: k, wert: werte[k] })), error: null }),
  };
  return q;
};
const stand = (n) => JSON.parse(werte[ERGEBNIS_PREFIX + n]);

test('Protokoll: Erfolg, dann Absturz behält den letzten Erfolg', async () => {
  await protokolliereLauf('meta_sync', async () => ({ ok: true }));
  const erfolg = stand('meta_sync');
  assert.equal(erfolg.ok, true);
  assert.equal(erfolg.letzter_ok, erfolg.start);
  await protokolliereLauf('meta_sync', async () => { assert.equal(stand('meta_sync').ende, undefined); throw new Error('kaputt'); });
  assert.deepEqual([stand('meta_sync').ok, stand('meta_sync').fehler, stand('meta_sync').letzter_ok], [false, 'kaputt', erfolg.start]);
});

test('Protokoll: Datenbankfehler hält den Lauf selbst nicht auf, die Übersicht wirft', async () => {
  dbFehler = 'weg';
  let lief = false;
  await protokolliereLauf('liegenbleiber', async () => { lief = true; });
  assert.equal(lief, true);
  await assert.rejects(ladeZeitplanUebersicht(), /weg/);
});

test('starteLauf: Freigabe mit Datum gilt, ohne Freigabe kein Lauf und kein Protokoll', async () => {
  let n = 0;
  werte[FREIGABE_SETTING] = 'tagesbericht@2026-12-21, wochenbericht';
  await starteLauf('meta_sync', async () => { n++; }, d('2026-12-22T04:10Z'));
  assert.equal(n, 0);
  assert.equal(werte[ERGEBNIS_PREFIX + 'meta_sync'], undefined);
  await starteLauf('tagesbericht', async () => { n++; }, d('2026-12-22T06:10Z'));
  assert.equal(n, 1);
  assert.equal(stand('tagesbericht').ok, true);
});

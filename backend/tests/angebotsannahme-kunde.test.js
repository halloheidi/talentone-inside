// Angebotsannahme + Projektwahl gegen eine kleine In-Memory-Datenbank (kein Netz).
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.SUPABASE_URL = 'http://127.0.0.1:1';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
const { supabase } = await import('../supabase.js');
const { ensureProjektForOffer } = await import('../auftrag-automation.js');
const { uebernimmFreiesProjekt } = await import('../projekt-zuordnung.js');

let db, nr;
function setze(t) { nr = 0; db = { talentone_kunden: [], talentone_projekte: [], talentone_jobs: [], talentone_offers: [], ...t }; }
supabase.from = (tab) => {
  const rows = (db[tab] ||= []);
  let op = 'select', werte, einzeln = false, max, sort; const f = [];
  const q = {
    select: () => q, insert: v => { op = 'insert'; werte = v; return q; }, update: v => { op = 'update'; werte = v; return q; },
    eq: (c, v) => { f.push(r => r[c] === v); return q; }, neq: (c, v) => { f.push(r => r[c] !== v); return q; },
    is: (c, v) => { f.push(r => (r[c] ?? null) === v); return q; },
    order: (c, o) => { sort = [c, o?.ascending !== false]; return q; }, limit: n => { max = n; return q; },
    single: () => { einzeln = true; return q; }, maybeSingle: () => { einzeln = true; return q; },
    then: (ok, nok) => Promise.resolve().then(() => {
      let r;
      if (op === 'insert') {
        r = (Array.isArray(werte) ? werte : [werte]).map(w => ({ id: `${tab.slice(10)}-neu${++nr}`, created_at: `2026-12-21T00:00:0${nr}Z`, ...w }));
        rows.push(...r);
      } else {
        r = rows.filter(x => f.every(p => p(x)));
        if (op === 'update') r.forEach(x => Object.assign(x, werte));
        if (sort) r = [...r].sort((a, b) => String(a[sort[0]] || '').localeCompare(String(b[sort[0]] || '')) * (sort[1] ? 1 : -1));
        if (max) r = r.slice(0, max);
      }
      r = r.map(x => ({ ...x }));
      return { data: einzeln ? (r[0] || null) : r, error: null };
    }).then(ok, nok),
  };
  return q;
};
const angebot = (x = {}) => ({ id: 'off1', brand: 'nowag_wirth', customer_id: null, easybill_document_id: '375', customer_snapshot: { company_name: 'Opheiden GmbH', email: null, zip_code: '41812' }, ...x });

test('Opheiden nachgestellt: ein Kunde, eine Stelle, ein Projekt mit Angebot', async () => {
  const o = angebot();
  setze({
    talentone_offers: [o],
    talentone_kunden: [{ id: 'k1', firmenname: 'Opheiden GMBH', email: 'fva@opheiden.de', close_lead_id: 'lead_x/' }],
    talentone_projekte: [{ id: 'p1', kunde_id: 'k1', projekt: '[Wartet auf Briefing]', status: 'kickoff_vereinbart', kickoff_termin: '2026-12-10' }],
    talentone_jobs: [{ id: 'j1', kunde_id: 'k1', stelle: 'Dachdeckermeister', projekt_id: null }],
  });
  const r = await ensureProjektForOffer({ ...o });
  assert.match(r.kunde_hinweis, /bestehenden Kunden „Opheiden GMBH“/);
  assert.equal(db.talentone_kunden.length, 1);
  assert.equal(db.talentone_offers[0].customer_id, 'k1');
  assert.equal(db.talentone_offers[0].kunden_hinweis, r.kunde_hinweis);
  assert.equal(db.talentone_projekte.length, 1);
  assert.deepEqual([r.projekt.id, r.projekt.offer_id, r.projekt.close_lead_id, r.projekt.status, r.projekt.kickoff_termin], ['p1', 'off1', 'lead_x/', 'kickoff_vereinbart', '2026-12-10']);
  assert.equal(db.talentone_jobs.length, 1);
  assert.equal(db.talentone_jobs[0].projekt_id, 'p1');
  const nochmal = await ensureProjektForOffer({ ...db.talentone_offers[0] });
  assert.equal(nochmal.created, false);
  assert.equal(db.talentone_projekte.length, 1);
});
test('unsicher: neuer Kunde mit Markierung', async () => {
  const o = angebot({ customer_snapshot: { company_name: 'Kermi GmbH', email: 'a@kermi.de' } });
  setze({ talentone_offers: [o], talentone_kunden: [{ id: 'k1', firmenname: 'Clivet GmbH', email: 'b@kermi.de' }] });
  const r = await ensureProjektForOffer({ ...o });
  assert.equal(db.talentone_kunden.length, 2);
  assert.equal(db.talentone_kunden[1].duplikat_von, 'k1');
  assert.match(r.kunde_hinweis, /mögliches Duplikat von „Clivet GmbH“/);
  assert.equal(r.projekt.kunde_id, db.talentone_kunden[1].id);
});
test('kein Treffer: Verhalten wie bisher, ohne Hinweis', async () => {
  const o = angebot({ additional_positions_count: 1 });
  setze({ talentone_offers: [o] });
  const r = await ensureProjektForOffer({ ...o });
  assert.equal(r.kunde_hinweis, null);
  assert.equal(db.talentone_kunden[0].duplikat_von, undefined);
  assert.equal(db.talentone_jobs.length, 2);
});
test('laufendes Projekt mit Platzhalternamen und dessen Stelle bleiben unberührt', async () => {
  const o = angebot({ customer_id: 'k1' });
  setze({
    talentone_offers: [o], talentone_kunden: [{ id: 'k1', firmenname: 'Opheiden' }],
    talentone_projekte: [{ id: 'p1', kunde_id: 'k1', projekt: '[Wartet auf Briefing]', status: 'live' }],
    talentone_jobs: [{ id: 'j1', kunde_id: 'k1', projekt_id: 'p1' }],
  });
  await ensureProjektForOffer({ ...o });
  assert.equal(db.talentone_projekte.length, 2);
  assert.equal(db.talentone_projekte[0].offer_id, undefined);
  assert.equal(db.talentone_jobs[0].projekt_id, 'p1');
});
test('neue Stelle nimmt Angebots-Projekt ohne Stelle, gepflegte Werte bleiben', async () => {
  const job = { id: 'j2', kunde_id: 'k1', stelle: 'Monteur', region: 'Köln', projekt_id: null };
  setze({
    talentone_projekte: [
      { id: 'zu', kunde_id: 'k1', offer_id: 'o0', status: 'abgeschlossen', created_at: '2026-12-09' },
      { id: 'platz', kunde_id: 'k1', projekt: '[Wartet auf Briefing]', status: 'vorbereitung', created_at: '2026-12-08' },
      { id: 'belegt', kunde_id: 'k1', offer_id: 'o1', status: 'vorbereitung', created_at: '2026-12-07' },
      { id: 'frei', kunde_id: 'k1', offer_id: 'o2', projekt: 'Firma — N&W', status: 'vorbereitung', garantie: true, created_at: '2026-12-01' },
    ],
    talentone_jobs: [{ id: 'j1', kunde_id: 'k1', projekt_id: 'belegt' }, job],
  });
  const p = await uebernimmFreiesProjekt({ ...job });
  assert.deepEqual([p.id, p.projekt, p.garantie, p.gesuchte_positionen, p.standorte], ['frei', 'Firma — N&W', true, 'Monteur', 'Köln']);
  assert.equal(db.talentone_jobs[1].projekt_id, 'frei');
  // nächste Stelle: jetzt bleibt nur der Platzhalter, danach nichts mehr
  db.talentone_jobs.push({ id: 'j3', kunde_id: 'k1', stelle: 'Meister' }, { id: 'j4', kunde_id: 'k1', stelle: 'Helfer' });
  const p3 = await uebernimmFreiesProjekt({ id: 'j3', kunde_id: 'k1', stelle: 'Meister' });
  assert.deepEqual([p3.id, p3.projekt], ['platz', 'Meister']);
  assert.equal(await uebernimmFreiesProjekt({ id: 'j4', kunde_id: 'k1', stelle: 'Helfer' }), null);
});

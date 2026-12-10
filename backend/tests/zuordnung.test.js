import { test } from 'node:test';
import assert from 'node:assert/strict';
import { istZuordnungUnklar } from '../zuordnung.js';

const job = { id: '8fb963de' };
test('unbekannter Funnel, aber ?job_id passt → nicht unklar', () => {
  assert.equal(istZuordnungUnklar({ pFunnelId: 'pl-funnel', funnel: null, jobIdParam: '8fb963de', job }), false);
});
test('unbekannter Funnel ohne ?job_id → unklar', () => {
  assert.equal(istZuordnungUnklar({ pFunnelId: 'x', funnel: null, jobIdParam: null, job }), true);
});
test('bekannter Funnel → nicht unklar', () => {
  assert.equal(istZuordnungUnklar({ pFunnelId: 'x', funnel: { id: 'f' }, jobIdParam: null, job }), false);
});
test('kein Perspective-Payload → nicht unklar', () => {
  assert.equal(istZuordnungUnklar({ pFunnelId: null, funnel: null, jobIdParam: null, job }), false);
});
test('?job_id zeigt auf andere Stelle als die aufgelöste → unklar', () => {
  assert.equal(istZuordnungUnklar({ pFunnelId: 'x', funnel: null, jobIdParam: 'anders', job }), true);
});

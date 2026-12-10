import { test } from 'node:test';
import assert from 'node:assert/strict';
import { werktageZwischen, istWerktag, bestimmeStufe, ebeneFuer, werktageMitPause, betreffFuer } from '../liegenbleiber.js';

test('Werktage: Mo→Do = 3, Fr→Mo = 1, Wochenende zählt nicht', () => {
  assert.equal(werktageZwischen('2026-12-07', '2026-12-10'), 3);
  assert.equal(werktageZwischen('2026-12-04', '2026-12-07'), 1);
  assert.equal(werktageZwischen('2026-12-05', '2026-12-06'), 0);
});
test('Feiertage: Weihnachten + Ostermontag 2027 sind keine Werktage', () => {
  assert.equal(istWerktag('2026-12-25'), false);
  assert.equal(istWerktag('2027-03-29'), false); // Ostermontag 2027
  assert.equal(werktageZwischen('2026-12-23', '2026-12-28'), 2); // 24. + 28.
});
const basis = { projektStatus: 'vorbereitung', jobCreatedAt: '2026-11-01T10:00:00Z', letzteRunde: null, review: null,
  letztesCreativeAt: null, funnelLive: false, funnelVorhanden: false, kampagneZugeordnet: false, checklisteOffen: true, liveSeit: null };
test('Stufe f: nichts passiert', () => {
  assert.deepEqual(bestimmeStufe(basis), { stufe: 'ohne_bewegung', seit: basis.jobCreatedAt });
});
test('Stufe a: Creatives da, nie Runde', () => {
  assert.equal(bestimmeStufe({ ...basis, letztesCreativeAt: '2026-12-01T09:00:00Z' }).stufe, 'creatives_ohne_review');
});
test('Stufe b: Runde versendet, Review offen', () => {
  const s = bestimmeStufe({ ...basis, letztesCreativeAt: 'x', letzteRunde: { at: '2026-12-02T09:00:00Z', runde: 1 }, review: { status: 'offen', updated_at: '2026-12-02T09:00:01Z' } });
  assert.deepEqual(s, { stufe: 'review_ohne_reaktion', seit: '2026-12-02T09:00:00Z' });
});
test('Stufe b entfällt bei manuell beantwortet', () => {
  const s = bestimmeStufe({ ...basis, letzteRunde: { at: '2026-12-02T09:00:00Z' }, review: { status: 'offen', manuell_beantwortet: true, updated_at: '2026-12-02T09:00:01Z' }, letztesCreativeAt: 'x' });
  assert.equal(s, null);
});
test('Ciecon-Fall: Karriereseiten-URL hinterlegt, Runde 2 offen → b, nicht e', () => {
  const s = bestimmeStufe({ ...basis, projektStatus: 'warte_auf_go', funnelLive: true, funnelVorhanden: true, liveSeit: 'x', letztesCreativeAt: 'x',
    letzteRunde: { at: '2026-12-10T10:01:04Z' }, review: { status: 'offen', updated_at: '2026-12-10T10:01:03Z' } });
  assert.equal(s.stufe, 'review_ohne_reaktion');
});
test('Ciecon-Fall gestern: Änderungen am 24.11., keine neue Runde → d', () => {
  const s = bestimmeStufe({ ...basis, letzteRunde: { at: '2026-11-09T16:31:37Z' }, review: { status: 'aenderungen', manuell_beantwortet: true, updated_at: '2026-11-24T11:56:37Z' } });
  assert.equal(s.stufe, 'aenderungen_ohne_runde');
});
test('Freigegeben + Funnel live + Kampagne fehlt → e', () => {
  const s = bestimmeStufe({ ...basis, funnelLive: true, liveSeit: '2026-12-05T00:00:00Z', letzteRunde: { at: '2026-12-02T09:00:00Z' }, review: { status: 'freigegeben', updated_at: '2026-12-03T09:00:00Z' } });
  assert.equal(s.stufe, 'live_ohne_kampagne');
});
test('Stufe c: freigegeben nach Runde, Funnel nicht live', () => {
  const s = bestimmeStufe({ ...basis, letzteRunde: { at: '2026-12-02T09:00:00Z' }, review: { status: 'freigegeben', updated_at: '2026-12-03T09:00:00Z' } });
  assert.equal(s.stufe, 'freigabe_funnel_nicht_live');
});
test('Stufe d: Änderungen, keine neue Runde', () => {
  const s = bestimmeStufe({ ...basis, letzteRunde: { at: '2026-12-02T09:00:00Z' }, review: { status: 'aenderungen', updated_at: '2026-12-03T09:00:00Z' } });
  assert.equal(s.stufe, 'aenderungen_ohne_runde');
});
test('Neue Runde nach Änderungen → wieder b', () => {
  const s = bestimmeStufe({ ...basis, letzteRunde: { at: '2026-12-05T09:00:00Z' }, review: { status: 'aenderungen', updated_at: '2026-12-03T09:00:00Z' } });
  assert.equal(s.stufe, 'review_ohne_reaktion');
});
test('Stufe e: Funnel live, Kampagne fehlt', () => {
  const s = bestimmeStufe({ ...basis, funnelLive: true, funnelVorhanden: true, liveSeit: '2026-12-01T00:00:00Z' });
  assert.equal(s.stufe, 'live_ohne_kampagne');
  assert.equal(bestimmeStufe({ ...basis, funnelLive: true, kampagneZugeordnet: true, checklisteOffen: false, liveSeit: 'x' }), null);
});
test('Live-Projekt ohne Funnel-Problem / abgeschlossen → nichts', () => {
  assert.equal(bestimmeStufe({ ...basis, projektStatus: 'live' }), null);
  assert.equal(bestimmeStufe({ ...basis, projektStatus: 'abgeschlossen' }), null);
});
test('Schwellen: a 3=Warnung, 5=Eskalation; b 4=Kunde, 7=Eskalation', () => {
  assert.equal(ebeneFuer('creatives_ohne_review', 2), null);
  assert.equal(ebeneFuer('creatives_ohne_review', 3), 'warnung');
  assert.equal(ebeneFuer('creatives_ohne_review', 5), 'eskalation');
  assert.equal(ebeneFuer('review_ohne_reaktion', 4), 'kunde_erinnert');
  assert.equal(ebeneFuer('review_ohne_reaktion', 7), 'eskalation');
  assert.equal(ebeneFuer('ohne_bewegung', 7), 'warnung');
});
test('Pause: still bis Datum, danach ab Pausenende zählen', () => {
  assert.equal(werktageMitPause('2026-11-02T09:00:00Z', '2026-12-10', '2026-12-10'), null);
  assert.equal(werktageMitPause('2026-11-02T09:00:00Z', '2026-12-07', '2026-12-10'), 3);
  assert.equal(werktageMitPause('2026-12-07T09:00:00Z', null, '2026-12-10'), 3);
});
test('Betreff Warnung/Eskalation', () => {
  const it = { werktage: 6, kunde: 'Ciecon', stelle: 'Monteur', stufe_label: 'Freigegeben, Funnel nicht live' };
  assert.equal(betreffFuer(it, 'warnung'), 'Liegt seit 6 Tagen: Ciecon / Monteur / Freigegeben, Funnel nicht live');
  assert.equal(betreffFuer(it, 'eskalation'), '!!!!!!!!!! Liegt seit 6 Tagen: Ciecon / Monteur / Freigegeben, Funnel nicht live');
});

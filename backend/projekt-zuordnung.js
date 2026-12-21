// Vorhandene Projekte wiederverwenden, statt für jede Stelle ein neues anzulegen.
import { supabase } from './supabase.js';

export const PLATZHALTER_PROJEKT = '[Wartet auf Briefing]';
const VOR_START = new Set(['vorbereitung', 'kickoff_vereinbart', 'onboarding']);
const BEENDET = new Set(['abgeschlossen', 'abgebrochen']);

/** Offene Projekte des Kunden, je mit `stellen` = Anzahl verknüpfter Stellen (neueste zuerst). */
export async function offeneProjekte(kundeId) {
  const { data: projekte, error } = await supabase.from('talentone_projekte').select('*')
    .eq('kunde_id', kundeId).order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  const { data: jobs, error: jErr } = await supabase.from('talentone_jobs')
    .select('id, projekt_id').eq('kunde_id', kundeId);
  if (jErr) throw new Error(jErr.message);
  return (projekte || []).filter(p => !BEENDET.has(p.status))
    .map(p => ({ ...p, stellen: (jobs || []).filter(j => j.projekt_id === p.id).length }));
}

/** Freies Projekt für eine neue Stelle: zuerst mit Angebot, sonst ein freier Platzhalter. */
export function waehleFreiesProjekt(projekte) {
  const frei = (projekte || []).filter(p => !p.stellen);
  return frei.find(p => p.offer_id) || frei.find(p => p.projekt === PLATZHALTER_PROJEKT) || null;
}

/** Platzhalter, der bei Angebotsannahme zum Auftragsprojekt wird. Nur vor dem Start: ein
    laufendes Projekt, das noch so heißt, gehört zu einem früheren Auftrag. */
export function wartendesPlatzhalterProjekt(projekte) {
  return (projekte || []).find(p => p.projekt === PLATZHALTER_PROJEKT && !p.offer_id && VOR_START.has(p.status)) || null;
}

/**
 * Verknüpft die Stelle mit einem freien Projekt. Leere Felder werden ergänzt,
 * gepflegte Vertragsdaten bleiben. Kein freies Projekt → null.
 */
export async function uebernimmFreiesProjekt(job, { projekte, patch = {} } = {}) {
  const p = waehleFreiesProjekt(projekte || await offeneProjekte(job.kunde_id));
  if (!p) return null;
  const { stellen: _stellen, ...projekt } = p;
  const wartet = !!job.formdata_komplett?._wartet_auf_briefing;
  const stelle = wartet ? '' : (job.stelle || '').trim();
  const upd = { ...patch, updated_at: new Date().toISOString() };
  if (!projekt.gesuchte_positionen && stelle) upd.gesuchte_positionen = stelle;
  if (!projekt.standorte && job.region) upd.standorte = job.region;
  if (projekt.projekt === PLATZHALTER_PROJEKT && stelle) upd.projekt = stelle;
  const { data, error } = await supabase.from('talentone_projekte').update(upd).eq('id', projekt.id).select().single();
  if (error) throw new Error(error.message);
  const { error: jErr } = await supabase.from('talentone_jobs').update({ projekt_id: projekt.id }).eq('id', job.id);
  if (jErr) throw new Error(jErr.message);
  return data;
}

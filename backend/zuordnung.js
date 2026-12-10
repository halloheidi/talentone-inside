// Ist die Stellen-Zuordnung einer Perspective-Bewerbung im /ingest-Pfad unklar?
//
// Unklar nur, wenn der Funnel in Inside unbekannt ist UND die Stelle nicht
// ausdrücklich per ?job_id mitkam. Hintergrund (VReSH Hofhelferpaar, 12/2026):
// Die PL-Variante lief über einen eigenen Perspective-Funnel, der in
// talentone_funnels nicht hinterlegt war. Obwohl der Webhook ?job_id trug,
// wurde jede Bewerbung als „Zuordnung unklar“ markiert + Warn-Mail an info@.
export function istZuordnungUnklar({ pFunnelId, funnel, jobIdParam, job }) {
  if (!pFunnelId || funnel) return false;
  if (jobIdParam && job && String(job.id) === String(jobIdParam)) return false;
  return true;
}

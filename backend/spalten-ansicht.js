// Spaltenansicht der Bewerberliste { reihenfolge, ausgeblendet, auto } — geteilt von
// Portal-Route (public.js) und interner Route „Für Kunden übernehmen" (bewerbungen.js).
// null = Standard; undefined = ungültig.
export function normalisiereSpaltenAnsicht(v) {
  if (v == null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) return undefined;
  const liste = (x) => Array.isArray(x)
    ? [...new Set(x.filter(i => typeof i === 'string' && i.length > 0 && i.length <= 400))].slice(0, 300)
    : [];
  return { reihenfolge: liste(v.reihenfolge), ausgeblendet: liste(v.ausgeblendet), auto: liste(v.auto) };
}

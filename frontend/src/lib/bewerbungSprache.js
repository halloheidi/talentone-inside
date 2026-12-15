// Fremdsprachige Bewerbungen: deutsche Fassung (bewerbungen.uebersetzung) vs. Original (antworten).
// Spiegel der Sprachcodes aus backend/bewerbung-sprache.js.
export const SPRACH_LABEL = {
  de: 'Deutsch', pl: 'Polnisch', en: 'Englisch', ru: 'Russisch', uk: 'Ukrainisch',
  tr: 'Türkisch', ar: 'Arabisch', ro: 'Rumänisch',
};

export function spracheVon(b) { return b?.sprache || 'de'; }
export function istFremdsprachig(b) { return spracheVon(b) !== 'de'; }

export function hatUebersetzung(b) {
  const a = Array.isArray(b?.antworten) ? b.antworten : null;
  const u = b?.uebersetzung?.antworten;
  return istFremdsprachig(b) && !!a && Array.isArray(u) && u.length === a.length;
}

/** Antworten für die Anzeige: deutsche Fassung (Standard) oder Original. KO bleibt aus dem Original. */
export function anzeigeAntworten(b, original = false) {
  const orig = Array.isArray(b?.antworten) ? b.antworten : [];
  if (original || !hatUebersetzung(b)) return orig;
  return orig.map((a, i) => ({ ...a, ...b.uebersetzung.antworten[i], ko: a?.ko === true || b.uebersetzung.antworten[i]?.ko === true }));
}

/** Tooltip des Sprach-Badges: Funnel-Name aus dem Roh-Payload. */
export function sprachTooltip(b) {
  const s = spracheVon(b);
  const funnel = b?.raw?.funnelName;
  return `${SPRACH_LABEL[s] || s.toUpperCase()}${funnel ? ` · Funnel: ${funnel}` : ''}`;
}

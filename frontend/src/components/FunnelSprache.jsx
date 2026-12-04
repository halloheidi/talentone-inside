// Funnel je Sprache (Migr. 127): Sprach-Badge, Funnel-Beschreibung, Ziel-Funnel-Hinweis.
// Datenquelle: GET /api/funnels?job_id=… → `funnels` (je Sprache der neueste, Kurzform).
import { getBrandBaseUrl } from '../lib/branding.js';

export const SPRACH_LABEL = { de: 'DE', pl: 'PL' };
export const SPRACH_NAME = { de: 'Deutsch', pl: 'Polnisch' };
const TYP_NAME = { perspective: 'Perspective', onepage: 'Extern/Onepage', intern: 'Tool-Funnel' };

export function SprachBadge({ sprache = 'de', style }) {
  const sp = sprache || 'de';
  return (
    <span title={`Sprache: ${SPRACH_NAME[sp] || sp}`}
      style={{ display: 'inline-block', padding: '1px 7px', borderRadius: 6, fontSize: 10, fontWeight: 800, letterSpacing: 0.05,
        border: '1px solid #0a0a0a', background: sp === 'de' ? '#fff' : '#0a0a0a', color: sp === 'de' ? '#0a0a0a' : '#fff', ...style }}>
      {SPRACH_LABEL[sp] || sp.toUpperCase()}
    </span>
  );
}

// Öffentlicher Link: externe Live-URL, sonst interner /f/:id (nur wenn veröffentlicht).
export function funnelOeffentlicheUrl(f, agentur) {
  if (!f) return null;
  if (f.url) return f.url;
  if (f.veroeffentlicht && !f.extern) return `${getBrandBaseUrl(agentur)}/f/${f.id}`;
  return null;
}

export function funnelBeschreibung(f, agentur) {
  if (!f) return '';
  const typ = TYP_NAME[f.funnel_typ] || (f.extern ? 'Extern' : 'Tool-Funnel');
  const url = funnelOeffentlicheUrl(f, agentur);
  return `${typ} · ${url ? 'live' : 'Entwurf'}`;
}

/**
 * Hinweis in der Creative-Galerie für eine Sprachfassung: auf welchen Funnel die
 * Ads dieser Sprache zeigen — oder Warnung, wenn es keinen Funnel der Sprache gibt.
 */
export function ZielFunnelHinweis({ sprache, funnels = [], agentur }) {
  if (!sprache) return null;
  const f = funnels.find(x => (x.sprache || 'de') === sprache);
  const name = SPRACH_NAME[sprache] || sprache;
  if (!f) {
    return (
      <div className="alert alert-warning" style={{ marginTop: 8, fontSize: 13 }}>
        ⚠️ <strong>Kein {SPRACH_LABEL[sprache] || sprache}-Funnel</strong> für diese Stelle. Die {name}-Ad-Copies behalten den Platzhalter „[Funnel-Link wird ergänzt]“
        und würden sonst auf den deutschen Funnel zeigen. Im Funnel-Bereich einen {SPRACH_LABEL[sprache]}-Funnel anlegen.
      </div>
    );
  }
  const url = funnelOeffentlicheUrl(f, agentur);
  return (
    <div style={{ marginTop: 8, fontSize: 13, padding: '8px 10px', background: '#f6f6f3', borderRadius: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <SprachBadge sprache={sprache} />
      <span><strong>Ziel-Funnel:</strong> {SPRACH_LABEL[sprache]}-Funnel ({funnelBeschreibung(f, agentur)})</span>
      {url
        ? <a href={url} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>{url}</a>
        : <span style={{ color: '#8a6d00', fontSize: 12 }}>noch nicht live — Ad-Copies behalten bis dahin den Platzhalter</span>}
    </div>
  );
}

/**
 * Umschalter im Funnel-Bereich: je Sprache ein Eintrag mit Badge + Typ/Status.
 * Fehlende Sprache → „anlegen" (öffnet dort die Typ-Auswahl).
 */
export function FunnelSprachLeiste({ funnels = [], aktiv = 'de', onWechsel, agentur, sprachen = ['de', 'pl'] }) {
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
      <span style={{ fontSize: 12, color: '#6b6b66', fontWeight: 600 }}>Funnels dieser Stelle:</span>
      {sprachen.map(sp => {
        const f = funnels.find(x => (x.sprache || 'de') === sp);
        const istAktiv = aktiv === sp;
        return (
          <button key={sp} type="button" onClick={() => onWechsel?.(sp)}
            className={`btn-ghost btn-sm ${istAktiv ? 'is-active' : ''}`}
            style={{ display: 'inline-flex', gap: 6, alignItems: 'center', opacity: f || istAktiv ? 1 : 0.75 }}
            title={f ? `${SPRACH_NAME[sp]}er Funnel` : `Noch kein ${SPRACH_LABEL[sp]}-Funnel — klicken zum Anlegen`}>
            <SprachBadge sprache={sp} />
            {f ? funnelBeschreibung(f, agentur) : `+ ${SPRACH_LABEL[sp]}-Funnel anlegen`}
          </button>
        );
      })}
    </div>
  );
}

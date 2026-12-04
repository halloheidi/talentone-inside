// Hintergrund-Läufe (Übersetzung, Creative-Generierung) als Badges — Datenquelle
// GET /api/laeufe (DB-gestützt, Migration 128). Pollt alle 8 s, solange etwas läuft,
// sonst jede Minute. Einsatz: Stellen-Kopf (je Stelle), Topbar (global), Heute.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';

export function galerieLink(l) {
  return l?.kunde_id ? `/kunden/${l.kunde_id}/jobs/${l.job_id}/creatives` : null;
}

export function useLaeufe({ jobId = null, stunden = 24 } = {}) {
  const [laeufe, setLaeufe] = useState([]);
  const timer = useRef(null);
  useEffect(() => {
    let weg = false;
    const lade = async () => {
      let next = 60_000;
      try {
        const q = new URLSearchParams({ stunden: String(stunden) });
        if (jobId) q.set('job_id', jobId);
        const res = await api(`/laeufe?${q}`);
        if (weg) return;
        const liste = res.laeufe || [];
        setLaeufe(liste);
        if (liste.some(l => l.status === 'laeuft')) next = 8_000;
      } catch { /* still: nächster Versuch */ }
      if (!weg) timer.current = setTimeout(lade, next);
    };
    lade();
    // Neuer Lauf irgendwo im Tool gestartet → sofort neu laden.
    const sofort = () => { clearTimeout(timer.current); lade(); };
    window.addEventListener('lauf-gestartet', sofort);
    return () => { weg = true; clearTimeout(timer.current); window.removeEventListener('lauf-gestartet', sofort); };
  }, [jobId, stunden]);
  return laeufe;
}

const FARBEN = {
  laeuft:      { bg: '#eff6ff', bd: '#93c5fd', fg: '#1e40af', icon: '⏳' },
  fertig:      { bg: '#ecfdf5', bd: '#6ee7b7', fg: '#065f46', icon: '✅' },
  fertig_warn: { bg: '#fffbeb', bd: '#fcd34d', fg: '#92400e', icon: '⚠️' },
  fehler:      { bg: '#fef2f2', bd: '#fca5a5', fg: '#991b1b', icon: '❌' },
  abgebrochen: { bg: '#fef2f2', bd: '#fca5a5', fg: '#991b1b', icon: '⛔' },
};

export function LaufBadge({ lauf, mitStelle = false }) {
  const key = lauf.status === 'fertig' && lauf.fehler_anzahl ? 'fertig_warn' : lauf.status;
  const f = FARBEN[key] || FARBEN.laeuft;
  const text = `${lauf.titel} ${lauf.fertig}/${lauf.gesamt}${lauf.fehler_anzahl ? ` · ${lauf.fehler_anzahl} Fehler` : ''}`;
  const titel = [
    lauf.status === 'laeuft' ? 'Läuft im Hintergrund — übersteht auch Deploys' : `Status: ${lauf.status}`,
    mitStelle ? null : (lauf.stelle ? `${lauf.stelle}${lauf.firmenname ? ` · ${lauf.firmenname}` : ''}` : null),
    `gestartet ${new Date(lauf.created_at).toLocaleString('de-DE')}`,
    lauf.beendet_at ? `beendet ${new Date(lauf.beendet_at).toLocaleString('de-DE')}` : null,
  ].filter(Boolean).join('\n');
  const inhalt = (
    <>
      <span aria-hidden>{f.icon}</span>
      <span>{text}</span>
      {mitStelle && lauf.stelle && <span style={{ fontWeight: 400, opacity: 0.8 }}>· {lauf.stelle}{lauf.firmenname ? ` (${lauf.firmenname})` : ''}</span>}
    </>
  );
  const style = {
    display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap',
    background: f.bg, color: f.fg, border: `1px solid ${f.bd}`,
    padding: '3px 10px', borderRadius: 100, fontSize: 12, fontWeight: 600, textDecoration: 'none',
  };
  const href = galerieLink(lauf);
  const badge = href
    ? <Link to={href} title={titel} style={style}>{inhalt}</Link>
    : <span title={titel} style={style}>{inhalt}</span>;
  if (lauf.status !== 'laeuft') return badge;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
      {badge}
      <AbbrechenKnopf lauf={lauf} farbe={f} />
    </span>
  );
}

// Bewusst abbrechen: Lauf → 'abgebrochen', wird nach einem Neustart NICHT wieder aufgenommen.
function AbbrechenKnopf({ lauf, farbe }) {
  const [busy, setBusy] = useState(false);
  async function abbrechen(e) {
    e.preventDefault(); e.stopPropagation();
    if (!confirm(`${lauf.titel} abbrechen?\n\nStand ${lauf.fertig}/${lauf.gesamt}. Das gerade laufende Bild wird noch fertig und gespeichert, danach startet kein weiteres. Der Lauf wird auch nach einem Neustart nicht fortgesetzt.`)) return;
    setBusy(true);
    try {
      await api(`/laeufe/${lauf.id}/abbrechen`, { method: 'POST' });
      window.dispatchEvent(new Event('lauf-gestartet')); // Badges sofort neu laden
    } catch (err) { alert('Abbrechen fehlgeschlagen: ' + err.message); }
    finally { setBusy(false); }
  }
  return (
    <button type="button" onClick={abbrechen} disabled={busy} title="Lauf abbrechen"
      style={{ border: `1px solid ${farbe.bd}`, background: '#fff', color: farbe.fg, borderRadius: 100,
        width: 22, height: 22, padding: 0, fontSize: 11, lineHeight: '20px', cursor: busy ? 'wait' : 'pointer' }}>
      {busy ? '…' : '✕'}
    </button>
  );
}

/**
 * Badges einer Stelle: laufende + in den letzten `stunden` beendete Läufe
 * (je Typ+Sprache nur der neueste, damit alte Läufe nicht stapeln).
 */
export function StellenLaufBadges({ jobId, stunden = 12 }) {
  const laeufe = useLaeufe({ jobId, stunden });
  const gesehen = new Set();
  const sichtbar = laeufe.filter(l => {
    const k = `${l.typ}:${l.sprache || ''}`;
    if (gesehen.has(k)) return false;
    gesehen.add(k);
    return true;
  });
  if (!sichtbar.length) return null;
  return <>{sichtbar.map(l => <LaufBadge key={l.id} lauf={l} />)}</>;
}

/** Globale Anzeige in der Topbar: nur laufende Läufe, überall im Tool sichtbar. */
export function TopbarLaeufe() {
  const laeufe = useLaeufe({ stunden: 1 });
  const aktiv = laeufe.filter(l => l.status === 'laeuft');
  if (!aktiv.length) return null;
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginRight: 12 }}>
      {aktiv.slice(0, 3).map(l => <LaufBadge key={l.id} lauf={l} mitStelle />)}
      {aktiv.length > 3 && <span style={{ fontSize: 12, color: '#6b6b66' }}>+{aktiv.length - 3}</span>}
    </div>
  );
}

/** Heute-Seite: alle laufenden + Läufe der letzten 24 h. */
export function HeuteLaeufe() {
  const laeufe = useLaeufe({ stunden: 24 });
  if (!laeufe.length) return null;
  const aktiv = laeufe.filter(l => l.status === 'laeuft').length;
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '0 0 12px' }}>
      <span style={{ fontSize: 12, fontWeight: 700, color: '#6b6b66' }}>
        Hintergrund-Läufe{aktiv ? ` (${aktiv} aktiv)` : ' (24 h)'}:
      </span>
      {laeufe.slice(0, 8).map(l => <LaufBadge key={l.id} lauf={l} mitStelle />)}
    </div>
  );
}

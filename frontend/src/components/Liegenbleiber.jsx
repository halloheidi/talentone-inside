// Liegenbleiber-Wächter: Heute-Kachel, Kanban-Badge, Pause an der Stelle.
// Daten kommen vom Backend (liegenbleiber.js); Schwellen stehen in
// backend/liegenbleiber-regeln.js.
import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';

const ROT = '#b42318';

function pfad(link) {
  try { return new URL(link).pathname; } catch { return link; }
}

/* „Abgebrochen" je Stelle: Pflichtgrund, setzt den Endstatus. */
function AbbrechenZeile({ it, onDone, onCancel }) {
  const [grund, setGrund] = useState('');
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState('');
  async function los() {
    if (!grund.trim()) return setFehler('Grund ist Pflicht.');
    setBusy(true); setFehler('');
    try { await api(`/jobs/${it.job_id}/abbrechen`, { method: 'POST', body: { grund } }); onDone?.(it.job_id); }
    catch (e) { setFehler(e.message || 'Fehler'); } finally { setBusy(false); }
  }
  return (
    <tr style={{ background: '#fff' }}>
      <td colSpan={7} style={{ padding: '6px' }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12 }}>„{it.stelle}" abbrechen — Grund:</span>
          <input autoFocus value={grund} maxLength={1000} onChange={e => setGrund(e.target.value)} onKeyDown={e => e.key === 'Enter' && los()}
            placeholder="z. B. Kunde hat abgesagt" style={{ flex: 1, minWidth: 220, fontSize: 12, padding: '3px 6px' }} />
          <button type="button" disabled={busy} onClick={los} style={{ fontSize: 11.5, fontWeight: 700, borderRadius: 100, padding: '3px 10px', border: 'none', background: ROT, color: '#fff', cursor: 'pointer' }}>Abbrechen bestätigen</button>
          <button type="button" onClick={onCancel} style={{ fontSize: 11.5, background: 'none', border: 'none', cursor: 'pointer' }}>Zurück</button>
          {fehler && <span style={{ color: ROT, fontSize: 12 }}>{fehler}</span>}
        </div>
      </td>
    </tr>
  );
}

/* Rote Kachel „Liegt zu lange (n)" — oben auf /heute, nicht wegklickbar. */
export function LiegtKachel({ items, onAbgebrochen }) {
  const [abbruch, setAbbruch] = useState(null);
  if (!items?.length) return null;
  return (
    <div role="alert" style={{ border: `2px solid ${ROT}`, background: '#fef3f2', borderRadius: 12, padding: '10px 14px', flexShrink: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
        <strong style={{ color: ROT, fontSize: 14 }}>⏳ Liegt zu lange ({items.length})</strong>
        <span style={{ fontSize: 11.5, color: '#7a271a' }}>Werktage seit dem letzten Schritt · Pause an der Stelle setzen, wenn auf den Kunden gewartet wird</span>
      </div>
      <div style={{ maxHeight: 190, overflowY: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: '#7a271a', fontSize: 11 }}>
              <th style={{ padding: '2px 6px' }}>Kunde</th><th style={{ padding: '2px 6px' }}>Stelle</th>
              <th style={{ padding: '2px 6px' }}>Stufe</th><th style={{ padding: '2px 6px', textAlign: 'right' }}>Tage</th>
              <th style={{ padding: '2px 6px' }}>Verantwortlich</th><th /><th />
            </tr>
          </thead>
          <tbody>
            {items.map(it => (<Fragment key={`${it.job_id}-${it.stufe}`}>
              <tr style={{ borderTop: '1px solid #fecdca' }}>
                <td style={{ padding: '3px 6px', fontWeight: 600 }}>{it.kunde}</td>
                <td style={{ padding: '3px 6px', maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={it.stelle}>{it.stelle}</td>
                <td style={{ padding: '3px 6px' }}>
                  {it.ebene === 'eskalation' && <span style={{ background: ROT, color: '#fff', borderRadius: 100, padding: '0 6px', fontSize: 10.5, fontWeight: 700, marginRight: 5 }}>Eskalation</span>}
                  {it.ebene === 'kunde_erinnert' && <span style={{ background: '#fde68a', color: '#7a4a00', borderRadius: 100, padding: '0 6px', fontSize: 10.5, fontWeight: 700, marginRight: 5 }}>Kunde erinnert</span>}
                  {it.stufe_label}
                </td>
                <td style={{ padding: '3px 6px', textAlign: 'right', fontWeight: 700, color: ROT }}>{it.werktage}</td>
                <td style={{ padding: '3px 6px', color: '#5a5955' }}>{it.verantwortlich || '—'}</td>
                <td style={{ padding: '3px 6px', textAlign: 'right' }}>
                  <button type="button" onClick={() => setAbbruch(abbruch === it.job_id ? null : it.job_id)} title="Stelle beenden (Endstatus, Pflichtgrund)"
                    style={{ fontSize: 11, background: '#fff', border: '1px solid #fda29b', color: '#7a271a', borderRadius: 100, padding: '1px 8px', cursor: 'pointer', whiteSpace: 'nowrap' }}>Abgebrochen</button>
                </td>
                <td style={{ padding: '3px 6px', textAlign: 'right' }}><Link to={pfad(it.link)} style={{ color: ROT, fontWeight: 600 }}>Öffnen →</Link></td>
              </tr>
              {abbruch === it.job_id && <AbbrechenZeile it={it} onCancel={() => setAbbruch(null)} onDone={(id) => { setAbbruch(null); onAbgebrochen?.(id); }} />}
            </Fragment>))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* Rotes Badge an Kanban-Karte/Stellen-Chip. */
export function LiegtBadge({ liegt }) {
  if (!liegt) return null;
  return (
    <span title={`Liegt seit ${liegt.werktage} Werktagen: ${liegt.stufe}`}
      style={{ fontSize: 10.5, fontWeight: 700, padding: '1px 7px', borderRadius: 100, background: ROT, color: '#fff', whiteSpace: 'nowrap' }}>
      ⏳ {liegt.werktage} T{liegt.ebene === 'eskalation' ? ' !' : ''}
    </span>
  );
}

function heuteIso() { return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }); }
function fmt(d) { return d ? new Date(`${d}T12:00:00`).toLocaleDateString('de-DE') : ''; }

/* „Warten auf Kunde bis <Datum>" mit Pflichtgrund — im Kopf der Stelle. */
export function LiegenPause({ job, onChange }) {
  const [offen, setOffen] = useState(false);
  const [bis, setBis] = useState('');
  const [grund, setGrund] = useState('');
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState('');
  const aktiv = job?.liegen_pause_bis && job.liegen_pause_bis >= heuteIso();

  async function speichern() {
    setFehler('');
    if (!bis) return setFehler('Datum fehlt.');
    if (!grund.trim()) return setFehler('Grund ist Pflicht.');
    setBusy(true);
    try {
      const r = await api(`/jobs/${job.id}/liegen-pause`, { method: 'PUT', body: { bis, grund } });
      onChange?.({ ...job, ...r }); setOffen(false); setBis(''); setGrund('');
    } catch (e) { setFehler(e.message || 'Fehler'); } finally { setBusy(false); }
  }
  async function aufheben() {
    setBusy(true);
    try {
      await api(`/jobs/${job.id}/liegen-pause`, { method: 'DELETE' });
      onChange?.({ ...job, liegen_pause_bis: null, liegen_pause_grund: null, liegen_pause_von: null, liegen_pause_am: null });
    } finally { setBusy(false); }
  }

  if (aktiv) {
    return (
      <div style={{ marginTop: 6, fontSize: 11.5, background: '#f3f3f1', border: '1px solid #e2e1dc', borderRadius: 8, padding: '6px 8px', color: '#44474d' }}>
        <div style={{ fontWeight: 700 }}>⏸ Warten auf Kunde bis {fmt(job.liegen_pause_bis)}</div>
        <div style={{ marginTop: 2 }} title={job.liegen_pause_von ? `gesetzt von ${job.liegen_pause_von}` : undefined}>{job.liegen_pause_grund}</div>
        <button type="button" disabled={busy} onClick={aufheben}
          style={{ marginTop: 4, fontSize: 11, background: 'none', border: 'none', color: '#1b3f80', cursor: 'pointer', padding: 0 }}>Pause aufheben</button>
      </div>
    );
  }
  if (!offen) {
    return (
      <button type="button" onClick={() => setOffen(true)}
        style={{ marginTop: 6, fontSize: 11.5, background: '#fff', border: '1px solid #d4d2cc', borderRadius: 100, padding: '3px 10px', cursor: 'pointer' }}>
        ⏸ Warten auf Kunde …
      </button>
    );
  }
  return (
    <div style={{ marginTop: 6, fontSize: 11.5, border: '1px solid #d4d2cc', borderRadius: 8, padding: 8, background: '#fff', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>Warten auf Kunde bis
        <input type="date" min={heuteIso()} value={bis} onChange={e => setBis(e.target.value)} style={{ fontSize: 12 }} />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>Grund (Pflicht)
        <input type="text" value={grund} maxLength={500} onChange={e => setGrund(e.target.value)} placeholder="z. B. Fotos kommen nach dem Urlaub" style={{ fontSize: 12 }} />
      </label>
      {fehler && <div style={{ color: ROT }}>{fehler}</div>}
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" disabled={busy} onClick={speichern} style={{ fontSize: 11.5, fontWeight: 700, borderRadius: 100, padding: '3px 10px', border: 'none', background: '#0a0a0a', color: '#fff', cursor: 'pointer' }}>Pausieren</button>
        <button type="button" onClick={() => { setOffen(false); setFehler(''); }} style={{ fontSize: 11.5, background: 'none', border: 'none', cursor: 'pointer' }}>Abbrechen</button>
      </div>
    </div>
  );
}

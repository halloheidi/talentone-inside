// Zeitplan-Übersicht auf /heute. Bewertung kommt fertig vom Backend (zeitplan-uebersicht.js).
// Ist alles gelaufen, steht nur die Kopfzeile da. Bei Ausfall klappt die Liste selbst auf.
import { useState } from 'react';

const ROT = '#b42318', GRUEN = '#166534', GRAU = '#6b6a65';
const STATUS = {
  frei: { text: 'frei', bg: '#dcfce7', farbe: GRUEN },
  aus: { text: 'aus', bg: '#f0efed', farbe: GRAU },
  feiertagssperre: { text: 'Feiertagssperre', bg: '#fef3c7', farbe: '#7a4a00' },
};
const zelle = { padding: '3px 6px', verticalAlign: 'top' };

function zeit(iso) {
  return iso ? new Date(iso).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'noch nie';
}
function ergebnis(z) {
  if (z.status !== 'frei') return '—';
  if (z.laeuft) return 'läuft gerade';
  if (z.ausfall) return z.ausfall;
  if (z.fehler) return z.fehler;
  return z.letzter_ok ? 'gelaufen' : 'wartet auf ersten Lauf';
}

export function ZeitplanKachel({ daten }) {
  const items = daten?.items || [];
  const problem = !items.length || items.some(z => z.rot || z.ausfall);
  const [offen, setOffen] = useState(null); // null = automatisch
  const zeigen = offen ?? problem;
  const rahmen = problem ? { border: `2px solid ${ROT}`, background: '#fef3f2' } : { border: '1px solid #ececea', background: '#fff' };
  if (!items.length) {
    return <div role="alert" style={{ ...rahmen, borderRadius: 12, padding: '8px 14px', flexShrink: 0, fontSize: 13, color: ROT }}>
      <strong>⏱ Zeitpläne: Prüfung nicht möglich</strong>{daten?.fehler ? ` (${daten.fehler})` : ''}
    </div>;
  }
  return (
    <div role={problem ? 'alert' : undefined} style={{ ...rahmen, borderRadius: 12, padding: '8px 14px', flexShrink: 0 }}>
      <button type="button" aria-expanded={zeigen} onClick={() => setOffen(!zeigen)}
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8, width: '100%', border: 'none', background: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', fontSize: 13 }}>
        <strong style={{ color: problem ? ROT : '#0a0a0a' }}>⏱ Zeitpläne: {daten.gelaufen} von {daten.soll} gelaufen</strong>
        {daten.ausgefallen.length > 0 && <span style={{ color: ROT }}>ausgefallen: {daten.ausgefallen.map(a => a.label).join(', ')}</span>}
        <span style={{ marginLeft: 'auto', color: GRAU, fontSize: 12 }}>{zeigen ? '▾ einklappen' : '▸ alle anzeigen'}</span>
      </button>
      {zeigen && (
        <div style={{ maxHeight: 340, overflow: 'auto', marginTop: 6 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: GRAU, fontSize: 11 }}>
                <th style={zelle}>Zeitplan</th><th style={zelle}>Soll</th><th style={zelle}>Letzter Lauf</th><th style={zelle}>Status</th><th style={zelle}>Ergebnis</th>
              </tr>
            </thead>
            <tbody>
              {items.map(z => {
                const s = STATUS[z.status] || STATUS.aus;
                return (
                  <tr key={z.name} style={{ borderTop: '1px solid #ececea', background: z.rot ? '#fee4e2' : undefined, color: z.rot ? ROT : z.status === 'aus' ? GRAU : undefined }}>
                    <td style={{ ...zelle, fontWeight: 600 }}>{z.rot && '🔴 '}{z.label}</td>
                    <td style={{ ...zelle, whiteSpace: 'nowrap' }}>{z.soll}</td>
                    <td style={{ ...zelle, whiteSpace: 'nowrap', fontWeight: z.rot ? 700 : 400 }}>{zeit(z.letzter_lauf)}</td>
                    <td style={zelle}><span style={{ background: s.bg, color: s.farbe, borderRadius: 100, padding: '0 8px', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>{s.text}</span></td>
                    <td style={{ ...zelle, color: z.ausfall || z.fehler ? ROT : undefined }}>
                      {ergebnis(z)}
                      {z.letzter_lauf && z.letzter_ok !== z.letzter_lauf && !z.laeuft && z.status === 'frei' && <span style={{ color: GRAU }}> · zuletzt erfolgreich: {zeit(z.letzter_ok)}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

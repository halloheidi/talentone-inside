// Mögliche Kunden-Duplikate aus der Angebotsannahme: Kachel auf /heute und Hinweis
// in der Kundenakte. Zusammenführen bleibt Handarbeit.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';

const TON = '#92400e';
const knopf = { fontSize: 11.5, background: '#fff', border: '1px solid #fcd34d', color: TON, borderRadius: 100, padding: '2px 10px', cursor: 'pointer', whiteSpace: 'nowrap' };

function KeinDuplikat({ kundeId, onDone }) {
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState('');
  async function los() {
    setBusy(true); setFehler('');
    try { await api(`/heute/duplikate/${kundeId}/kein-duplikat`, { method: 'POST' }); onDone?.(kundeId); }
    catch (e) { setFehler(e.message || 'Fehler'); setBusy(false); }
  }
  return (<>
    <button type="button" disabled={busy} onClick={los} style={knopf}>Kein Duplikat</button>
    {fehler && <span style={{ color: '#b42318', fontSize: 12 }}>{fehler}</span>}
  </>);
}

export function DuplikatKachel({ items, onErledigt }) {
  if (!items?.length) return null;
  return (
    <div role="status" style={{ border: '2px solid #fcd34d', background: '#fffbeb', borderRadius: 12, padding: '10px 14px', flexShrink: 0 }}>
      <strong style={{ color: TON, fontSize: 14 }}>👥 Mögliche Kunden-Duplikate ({items.length})</strong>
      <div style={{ maxHeight: 150, overflowY: 'auto', marginTop: 4 }}>
        {items.map(it => (
          <div key={it.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', borderTop: '1px solid #fde68a', padding: '5px 0', fontSize: 12.5 }}>
            <span style={{ flex: 1, minWidth: 220 }}>
              <Link to={`/kunden/${it.id}`} style={{ fontWeight: 700, color: TON }}>{it.firmenname || 'Ohne Namen'}</Link>
              {' '}ist möglicherweise ein Duplikat von{' '}
              <Link to={`/kunden/${it.von.id}`} style={{ fontWeight: 700, color: TON }}>{it.von.firmenname || 'Ohne Namen'}</Link>
              {it.grund && <span style={{ color: '#5a5955' }}> · {it.grund}</span>}
            </span>
            <KeinDuplikat kundeId={it.id} onDone={onErledigt} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function DuplikatHinweis({ kunde, von }) {
  if (!kunde?.duplikat_von) return null;
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 10, padding: '8px 12px', margin: '0 0 12px', fontSize: 13, color: TON }}>
      <span>👥 Mögliches Duplikat von <Link to={`/kunden/${kunde.duplikat_von}`} style={{ fontWeight: 700, color: TON }}>{von?.firmenname || 'anderem Kunden'}</Link>{kunde.duplikat_grund ? ` (${kunde.duplikat_grund})` : ''}</span>
    </div>
  );
}

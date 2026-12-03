import { useEffect, useState } from 'react';
import Modal from './Modal.jsx';
import { api } from '../lib/api.js';

// Bearbeiten einer Creative-Übersetzung (Sprachvariante). Zeigt je Textfeld die
// deutsche Vorlage + editierbare Übersetzung; Speichern rendert die Textebene neu
// (gleiches Bild, gleiche Positionen). Bei KI-Varianten zusätzlich: Basisbild
// textfrei neu erzeugen (Fallback, wenn die Textentfernung unsauber war).

const LABEL = {
  hook: 'Hook / Spruch',
  textblock: 'Textblock',
  stelle: 'Stellentitel',
  pill: 'Info-Zeile',
  punkte: 'Stichpunkte (eine Zeile je Punkt)',
};
const ORDER = ['hook', 'textblock', 'stelle', 'pill', 'punkte'];

export default function UebersetzungModal({ creative, onClose, onSaved }) {
  const [daten, setDaten] = useState(null);
  const [werte, setWerte] = useState({});
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!creative) return;
    setDaten(null); setErr('');
    api(`/creatives/${creative.id}/uebersetzung`)
      .then(res => {
        setDaten(res);
        const w = {};
        for (const [k, v] of Object.entries(res.texte || {})) w[k] = Array.isArray(v) ? v.join('\n') : (v ?? '');
        setWerte(w);
      })
      .catch(e => setErr(e.message));
  }, [creative]);

  async function speichern(methode) {
    setBusy(methode || 'text'); setErr('');
    try {
      const texte = { ...werte };
      if (texte.punkte !== undefined) texte.punkte = String(texte.punkte).split('\n').map(s => s.trim()).filter(Boolean);
      const res = await api(`/creatives/${creative.id}/uebersetzung`, { method: 'PATCH', body: { texte, ...(methode ? { methode } : {}) } });
      onSaved?.(res.creative);
      onClose();
    } catch (e) { setErr(e.message); }
    finally { setBusy(''); }
  }

  const de = daten?.de_texte || {};
  const deText = (k) => (Array.isArray(de[k]) ? de[k].join('\n') : (de[k] || ''));
  const felder = ORDER.filter(k => k in werte);
  const istKi = daten?.quelle === 'ki-text-entfernt';

  return (
    <Modal
      open={!!creative}
      onClose={() => !busy && onClose()}
      title={`Übersetzung bearbeiten (${(creative?.sprache || '').toUpperCase()})`}
      footer={
        <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', width: '100%', flexWrap: 'wrap' }}>
          <div>
            {istKi && (
              <button className="btn-ghost btn-sm" disabled={!!busy}
                onClick={() => { if (confirm('Basisbild komplett neu erzeugen (Szene ohne Text)?\n\nNur nutzen, wenn beim Entfernen des deutschen Textes Reste geblieben sind. Kostet einen Bild-Credit, dauert ~1 Minute.')) speichern('neu'); }}
                title="Fallback: Szene textfrei neu erzeugen statt nur Text zu entfernen">
                {busy === 'neu' ? 'Erzeuge neu…' : '🖼 Basisbild neu (ohne Text)'}
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn-ghost" onClick={onClose} disabled={!!busy}>Abbrechen</button>
            <button className="btn-primary" onClick={() => speichern()} disabled={!!busy || !daten}>
              {busy === 'text' ? 'Rendere…' : 'Speichern & neu rendern'}
            </button>
          </div>
        </div>
      }
    >
      {!daten && !err && <div className="empty">Lade…</div>}
      {err && <div className="alert alert-error" style={{ marginBottom: 12 }}>{err}</div>}
      {daten && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ fontSize: 12, color: 'var(--ink-3)', margin: 0 }}>
            Bild und Positionen bleiben gleich, nur die Texte werden neu gesetzt. Zu lange Zeilen verkleinert der Renderer automatisch.
            {istKi && ' Der deutsche Text wurde aus dem KI-Bild entfernt; der polnische liegt als eigene Ebene darüber.'}
          </p>
          {felder.map(k => {
            const warn = (daten.warnungen || []).filter(w => w.feld === k);
            return (
              <div key={k}>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-2)' }}>{LABEL[k] || k}</label>
                {deText(k) && (
                  <div style={{ fontSize: 12, color: 'var(--ink-4)', whiteSpace: 'pre-wrap', margin: '2px 0 4px' }}>DE: {deText(k)}</div>
                )}
                <textarea
                  value={werte[k]}
                  onChange={e => setWerte(prev => ({ ...prev, [k]: e.target.value }))}
                  rows={Math.min(6, Math.max(2, String(werte[k] || '').split('\n').length + 1))}
                  style={{ width: '100%', fontSize: 14, padding: 8, border: '1px solid var(--line, #ececea)', borderRadius: 8, fontFamily: 'inherit' }}
                />
                {warn.length > 0 && (
                  <div style={{ fontSize: 11, color: '#9a5b00' }}>
                    ⚠ Zeile {warn.map(w => w.zeile).join(', ')} deutlich länger als Deutsch — Schrift wird dort kleiner.
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}

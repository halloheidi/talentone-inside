import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';

// Creatives V2 · Bildquelle „Konzept nachbauen“: Referenzbild wählen, Texte ändern,
// Fußzeile prüfen, drei Formate erzeugen. Prüfergebnis je Bild (rot = Zahl/Text stimmt nicht).

const ROT = '#dc2626';
const kachel = aktiv => ({ padding: 0, borderRadius: 8, overflow: 'hidden', cursor: 'pointer', background: '#fff', border: aktiv ? '2px solid #1b3f80' : '1px solid var(--line)' });
const fehlerText = e => e.body?.error || e.message;

export function KonzeptNachbau({ job, fotos, onFertig }) {
  const [entwuerfe, setEntwuerfe] = useState([]);
  const [gewaehlt, setGewaehlt] = useState(null);   // Schlüssel der Kachel
  const [k, setK] = useState(null);                 // Antwort von /lesen
  const [texte, setTexte] = useState([]);
  const [fuss, setFuss] = useState({});
  const [zahlen, setZahlen] = useState(null);       // unbelegte Zahlen vor dem Start
  const [lauf, setLauf] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const anfrage = useRef(0);

  useEffect(() => {
    api(`/creatives?job_id=${job.id}`).then(r => setEntwuerfe((r.creatives || []).filter(c => c.typ === 'bild' && c.bild_url))).catch(e => setErr(fehlerText(e)));
  }, [job.id]);

  // Laufenden Bau verfolgen, bis er beendet ist.
  useEffect(() => {
    if (!lauf?.id || lauf.status !== 'laeuft') return undefined;
    const t = setInterval(async () => {
      try {
        const r = await api(`/laeufe?job_id=${job.id}`);
        const l = (r.laeufe || []).find(x => x.id === lauf.id);
        if (!l) return;
        if (l.fertig !== lauf.fertig || l.status !== lauf.status) { setLauf(l); onFertig?.(); }
      } catch { /* nächster Takt */ }
    }, 6000);
    return () => clearInterval(t);
  }, [lauf, job.id, onFertig]);

  async function lesen(schluessel, body) {
    const nr = ++anfrage.current;
    setGewaehlt(schluessel); setK(null); setZahlen(null); setErr(''); setBusy('lesen');
    try {
      const r = await api('/creatives/v2/konzept/lesen', { method: 'POST', body: { job_id: job.id, ...body } });
      if (nr !== anfrage.current) return;
      setK(r); setTexte(r.texte); setFuss(r.fuss);
    } catch (e) { if (nr === anfrage.current) setErr(fehlerText(e)); }
    finally { if (nr === anfrage.current) setBusy(''); }
  }
  function hochladen(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => lesen('upload', { upload: reader.result });
    reader.onerror = () => setErr('Datei konnte nicht gelesen werden.');
    reader.readAsDataURL(file);
  }
  async function starten(trotzdem = false) {
    setBusy('start'); setErr(''); setZahlen(null);
    try {
      const r = await api('/creatives/v2/konzept/start', { method: 'POST', body: { job_id: job.id, referenz: k.referenz, texte, fuss, trotzdem } });
      setLauf({ id: r.lauf_id, status: 'laeuft', fertig: 0, gesamt: 3 });
    } catch (e) { if (e.body?.punkte) setZahlen(e.body.punkte); else setErr(fehlerText(e)); }
    finally { setBusy(''); }
  }

  const aendere = (i, neu) => { setZahlen(null); setTexte(p => p.map((t, j) => (j === i ? { ...t, neu } : t))); };
  const laeuft = lauf?.status === 'laeuft';
  const geaendert = texte.filter(t => t.neu !== t.alt).length;

  return (
    <div>
      {err && <div className="alert alert-error" style={{ marginBottom: 10 }}>{err}</div>}
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>1. Referenzbild wählen</div>
      <label className="btn-ghost btn-sm" style={{ display: 'inline-block', cursor: 'pointer', marginBottom: 8 }}>
        Bild hochladen
        <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => { hochladen(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 8, maxHeight: 280, overflowY: 'auto' }}>
        {entwuerfe.map(c => (
          <button key={c.id} type="button" title="Früherer Entwurf" style={kachel(gewaehlt === c.id)} onClick={() => lesen(c.id, { referenz: { creative_id: c.id } })}>
            <img src={c.bild_url} alt="Entwurf" loading="lazy" style={{ width: '100%', display: 'block' }} />
          </button>
        ))}
        {fotos.filter(f => f.ki_verarbeitung_erlaubt !== false).map(f => (
          <button key={f.id} type="button" title={f.beschreibung || 'Bild aus der Akte'} style={kachel(gewaehlt === f.id)} onClick={() => lesen(f.id, { referenz: { foto_id: f.id } })}>
            <img src={f.bild_url} alt="Bild aus der Akte" loading="lazy" style={{ width: '100%', display: 'block' }} />
          </button>
        ))}
      </div>
      {busy === 'lesen' && <p className="pane-hint">Texte im Bild werden gelesen …</p>}

      {k && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 260px) 1fr', gap: 16, marginTop: 16 }}>
          <img src={k.referenz_url} alt="Referenz" style={{ width: '100%', borderRadius: 8, border: '1px solid var(--line)' }} />
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>2. Texte ändern</div>
            <p style={{ fontSize: 12, color: 'var(--ink-3)', margin: '2px 0 8px' }}>Nur geänderte Zeilen werden im Bild ersetzt. Leeres Feld entfernt den Text.</p>
            {texte.length === 0 && <p className="pane-hint">Im Bild wurde kein Text gefunden. Bitte ein Konzept mit Text wählen.</p>}
            {texte.map((t, i) => (
              <input key={i} type="text" aria-label={`Text ${i + 1}, bisher ${t.alt}`} title={`Bisher: ${t.alt}`} value={t.neu} onChange={e => aendere(i, e.target.value)} placeholder={`entfernt: ${t.alt}`}
                style={{ width: '100%', marginBottom: 4, padding: '7px 10px', fontSize: 13, border: '1px solid var(--line)', borderRadius: 7, background: t.neu !== t.alt ? '#fff7e6' : '#fff' }} />
            ))}
            <div style={{ fontSize: 13, fontWeight: 600, margin: '12px 0 4px' }}>3. Fußzeile</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {[['titel', 'Titel'], ['kunde', 'Kunde (kurz)'], ['ort', 'Ort'], ['cta', 'Aufruf']].map(([f, l]) => (
                <label key={f} className="field" style={{ fontSize: 12, marginBottom: 0 }}><span>{l}</span>
                  <input type="text" value={fuss[f] || ''} onChange={e => setFuss(p => ({ ...p, [f]: e.target.value }))} /></label>
              ))}
            </div>
            <details style={{ fontSize: 12, marginTop: 10 }}>
              <summary style={{ cursor: 'pointer' }}>Faktenliste der Stelle ({k.fakten.length})</summary>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{k.fakten.map((f, i) => <li key={i}>{f.quelle}: {f.text}</li>)}</ul>
            </details>
            {k.freigabe_fehlt && <div style={{ color: ROT, fontSize: 12.5, marginTop: 8 }}>Für das Referenzbild fehlt eine Freigabe: Die Ergebnisse sind nicht versendbar.</div>}
            {zahlen && (
              <div style={{ border: `2px solid ${ROT}`, borderRadius: 8, padding: 10, marginTop: 10, fontSize: 12.5 }}>
                <strong style={{ color: ROT }}>Zahlen ohne Beleg in der Stelle</strong>
                <ul style={{ margin: '4px 0 8px', paddingLeft: 18 }}>{zahlen.map((z, i) => <li key={i}>{z.meldung} ({z.text})</li>)}</ul>
                <button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => starten(true)}>Trotzdem bauen, Bild bleibt rot markiert</button>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, marginTop: 12 }}>
              <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>{geaendert} {geaendert === 1 ? 'Änderung' : 'Änderungen'} · 3 KI-Bilder (4:5, 1:1, 9:16)</span>
              <button type="button" className="btn-primary" disabled={!!busy || laeuft || !texte.some(t => t.neu.trim()) || !fuss.titel?.trim()} onClick={() => starten()}>{busy === 'start' ? 'Startet …' : laeuft ? 'Läuft …' : 'Konzept nachbauen'}</button>
            </div>
          </div>
        </div>
      )}
      {lauf && (
        <div className={`alert${lauf.status === 'laeuft' || lauf.status === 'fertig' ? '' : ' alert-error'}`} style={{ marginTop: 12 }}>
          {laeuft ? `${lauf.fertig || 0} von 3 Formaten fertig. Läuft im Hintergrund weiter, auch wenn du die Seite verlässt.` : `Beendet: ${lauf.fertig || 0} von 3 Formaten.`}
          {(lauf.fehler || []).map((f, i) => <div key={i}>{f.fehler}</div>)}
        </div>
      )}
    </div>
  );
}

/** Prüfergebnis unter einem nachgebauten Creative. */
export function KonzeptPruefung({ creative }) {
  const p = creative.render_spec?.kind === 'konzept' ? creative.render_spec.pruefung : null;
  if (!p) return null;
  if (p.status === 'ok') return <div style={{ background: '#dcfce7', color: '#166534', fontSize: 11, fontWeight: 700, padding: '4px 6px' }}>Texte und Zahlen geprüft</div>;
  const rot = p.status === 'rot';
  return (
    <div style={{ background: rot ? ROT : '#fef3c7', color: rot ? '#fff' : '#92400e', fontSize: 11, padding: '4px 6px' }}>
      <strong>{rot ? 'Bildtexte prüfen' : 'Nicht geprüft'}</strong>
      {p.punkte.map((x, i) => <div key={i}>{x.meldung}</div>)}
    </div>
  );
}

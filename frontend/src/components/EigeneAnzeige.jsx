import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';

// Creatives V2 · Modus „Eigene Anzeige“ (Foto + Typografie, keine KI-Szene).
// 1. Ausgangslage-Karte (Stellenfakten, CTR/CPL, laufende Creatives, Fotos, Farben)
// 2. Assistent entwirft 4 Motive (Entwurf, editierbar, Vorschau 1:1)
// 3. Ausgewählte Motive → je 1:1 / 4:5 / 9:16 als normale Creatives (render_spec.kind='eigene_anzeige')

const VORLAGEN = [
  { k: 'foto_oben', l: 'Foto oben', sub: 'Foto oben, Farbfläche mit Text unten' },
  { k: 'nur_typo', l: 'Nur Typo', sub: 'Hauptfarbe voll, große Überschrift' },
  { k: 'kacheln', l: 'Kacheln', sub: 'Hell, 6 Benefit-Kacheln' },
];

const chip = (bg, c) => ({ fontSize: 10.5, fontWeight: 700, color: c, background: bg, borderRadius: 5, padding: '2px 6px', display: 'inline-block' });
const FREIGABE_CHIP = { ok: chip('#dcfce7', '#166534'), fehlt: chip('#fef3c7', '#92400e'), gesperrt: chip('#fee2e2', '#991b1b') };

export function EigeneAnzeige({ job, onRendered }) {
  const [a, setA] = useState(null);
  const [laden, setLaden] = useState(true);
  const [err, setErr] = useState('');
  const [wunsch, setWunsch] = useState('');
  const [motive, setMotive] = useState([]);
  const [auswahl, setAuswahl] = useState({});
  const [vorschau, setVorschau] = useState({});
  const [busy, setBusy] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    setLaden(true);
    api(`/creatives/v2/eigene-anzeige/ausgangslage?job_id=${job.id}`)
      .then(setA).catch(e => setErr(e.body?.error || e.message)).finally(() => setLaden(false));
  }, [job.id]);

  async function entwerfen() {
    setBusy('motive'); setErr(''); setInfo('');
    try {
      const r = await api('/creatives/v2/eigene-anzeige/motive', { method: 'POST', body: { job_id: job.id, wunsch } });
      setMotive(r.motive || []); setAuswahl(Object.fromEntries((r.motive || []).map((_, i) => [i, true]))); setVorschau({});
      setInfo(`4 Motive entworfen (${r.tokens?.input}/${r.tokens?.output} Token, ca. ${r.kosten_usd} $).`);
    } catch (e) { setErr(e.body?.error || e.message); }
    finally { setBusy(''); }
  }

  async function zeigeVorschau(i) {
    setBusy(`v${i}`); setErr('');
    try {
      const r = await api('/creatives/v2/eigene-anzeige/vorschau', { method: 'POST', body: { job_id: job.id, motiv: motive[i], format: 'quadrat' } });
      setVorschau(p => ({ ...p, [i]: { bild: r.bild, freigabe_fehlt: r.freigabe_fehlt } }));
      setMotive(p => p.map((m, j) => j === i ? { ...r.motiv } : m));
    } catch (e) { setErr(e.body?.error || e.message); }
    finally { setBusy(''); }
  }

  async function rendern() {
    const gewaehlt = motive.filter((_, i) => auswahl[i]);
    if (!gewaehlt.length) return;
    setBusy('render'); setErr(''); setInfo('');
    try {
      const r = await api('/creatives/v2/eigene-anzeige/render', { method: 'POST', body: { job_id: job.id, motive: gewaehlt } });
      const n = (r.creatives || []).length;
      const gesperrt = (r.creatives || []).filter(c => c.render_spec?.freigabe_fehlt).length;
      setInfo(`${n} Creatives angelegt (${gewaehlt.length} Motive × 3 Formate).${gesperrt ? ` ${gesperrt} davon mit „Freigabe fehlt“, nicht versendbar.` : ''}`);
      onRendered?.();
    } catch (e) { setErr(e.body?.error || e.message); }
    finally { setBusy(''); }
  }

  const setFeld = (i, k, v) => setMotive(p => p.map((m, j) => j === i ? { ...m, [k]: v } : m));

  if (laden) return <p className="pane-hint">Ausgangslage wird geladen (Fotos, Kampagnenzahlen) …</p>;
  if (!a) return <div className="alert alert-error">{err || 'Ausgangslage nicht ladbar.'}</div>;

  return (
    <div>
      {err && <div className="alert alert-error" style={{ marginBottom: 10 }}>{err}</div>}
      {info && <div className="alert" style={{ marginBottom: 10, background: '#e7f6ec', color: '#0a5c2b' }}>{info}</div>}
      <AusgangslageKarte a={a} />

      <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 12, margin: '14px 0' }}>
        <strong style={{ fontSize: 13 }}>Assistent: 4 Motive entwerfen</strong>
        <p style={{ fontSize: 12, color: 'var(--ink-3)', margin: '4px 0 8px' }}>Die Karte oben geht als Kontext an den Assistenten. Er liefert Entwürfe, nichts wird gespeichert, bis du renderst.</p>
        <textarea rows={2} value={wunsch} onChange={e => setWunsch(e.target.value)} placeholder="Optional: Wunsch des Teams, z. B. „ein Motiv mit dem Chef-Foto“" style={{ width: '100%' }} />
        <div style={{ marginTop: 8 }}>
          <button className="btn-primary" disabled={busy === 'motive'} onClick={entwerfen}>{busy === 'motive' ? 'Entwirft …' : motive.length ? '↻ Neu entwerfen' : '✨ 4 Motive entwerfen'}</button>
        </div>
      </div>

      {motive.length > 0 && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(420px, 1fr))', gap: 12 }}>
            {motive.map((m, i) => (
              <MotivKarte key={i} m={m} i={i} fotos={a.fotos} jobId={job.id} faehig={a.faehig || {}} setMotiv={nm => setMotive(p => p.map((x, j) => j === i ? { ...x, ...nm } : x))} gewaehlt={!!auswahl[i]} onWahl={v => setAuswahl(p => ({ ...p, [i]: v }))}
                setFeld={(k, v) => setFeld(i, k, v)} vorschau={vorschau[i]} busy={busy === `v${i}`} onVorschau={() => zeigeVorschau(i)} />
            ))}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 10, marginTop: 12 }}>
            <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>{Object.values(auswahl).filter(Boolean).length} Motive × 3 Formate (1:1, 4:5, 9:16)</span>
            <button className="btn-primary" disabled={busy === 'render' || !Object.values(auswahl).some(Boolean)} onClick={rendern}>{busy === 'render' ? 'Rendere …' : 'Ausgewählte rendern'}</button>
          </div>
        </>
      )}
    </div>
  );
}

function AusgangslageKarte({ a }) {
  const f = a.fakten || {};
  const k = a.kampagne;
  const zahl = (b) => b ? `CTR ${b.ctr ?? '–'} % · CPL ${b.cpl != null ? `${b.cpl} €` : '–'} · ${b.ausgaben} € · ${b.leads} ${b.leads_quelle === 'meta' ? 'Leads' : 'Bewerbungen'}` : '–';
  return (
    <div style={{ border: '1px solid #cdddff', background: '#f7f9ff', borderRadius: 12, padding: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 8 }}>
        <strong style={{ fontSize: 14 }}>Ausgangslage · {a.job.stelle}{a.job.ort ? `, ${a.job.ort}` : ''}</strong>
        <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', fontSize: 11, color: 'var(--ink-3)' }} title={`Farben aus ${a.farben.quelle}`}>
          <span style={{ width: 16, height: 16, borderRadius: 4, background: a.farben.haupt, border: '1px solid #0002' }} />
          <span style={{ width: 16, height: 16, borderRadius: 4, background: a.farben.akzent, border: '1px solid #0002' }} />
          {a.farben.haupt} / {a.farben.akzent} {a.farben.quelle !== 'kunde.farben' && `(aus ${a.farben.quelle === 'logo' ? 'Logo' : 'Standard'})`}
        </span>
      </div>
      {a.farben.warnung && <div style={{ ...chip('#fef3c7', '#92400e'), fontSize: 11.5, marginBottom: 8 }}>⚠ {a.farben.warnung}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, fontSize: 12.5 }}>
        <div>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>Stellenfakten</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>{(f.benefits || []).map(b => <span key={b} className="chip" style={{ fontSize: 11 }}>{b}</span>)}</div>
          <div>Arbeitszeit: {f.arbeitszeit || 'unbekannt'}</div>
          <div>Firmenwagen: {f.firmenwagen} · Notdienst: {f.notdienst} · Wochenende: {f.wochenende}</div>
          <div>Montage: {f.montage} · Team: {f.team || 'unbekannt'} · Ansprache: <strong>{f.ansprache}</strong></div>
        </div>
        <div>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>Kampagne{k?.status ? ` (${k.status})` : ''}</div>
          {!k ? <div style={{ color: 'var(--ink-3)' }}>Keine Meta-Kampagne verknüpft.</div> : k.keine_daten ? <div style={{ color: 'var(--ink-3)' }}>Keine Zahlen.</div> : (
            <>
              <div>Erste 14 Tage: {zahl(k.erste14)}</div>
              <div>Letzte 30 Tage: {zahl(k.letzte30)}</div>
              <div>Änderung: CTR {k.ctr_aenderung_pct ?? '–'} % · CPL {k.cpl_aenderung_pct ?? '–'} %</div>
              {k.warnung && <div style={{ marginTop: 6, ...chip('#fee2e2', '#991b1b'), fontSize: 11.5 }}>⚠ {k.warnung}</div>}
            </>
          )}
        </div>
      </div>

      <div style={{ fontSize: 12.5, marginTop: 10 }}>
        <div style={{ fontWeight: 700, marginBottom: 4 }}>Laufende Creatives ({a.creatives.reduce((s, c) => s + c.anzahl, 0)})</div>
        {a.creatives.length === 0 ? <span style={{ color: 'var(--ink-3)' }}>keine</span> : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {a.creatives.map(c => c.ohne_text ? (
              <div key={c.botschaft} style={{ width: '100%' }}>
                <span style={{ fontSize: 11, color: 'var(--ink-3)' }}>{c.anzahl} ohne hinterlegten Text (Botschaft nur im Bild):</span>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>{(c.bilder || []).map(u => <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt="" style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--line)' }} /></a>)}</div>
              </div>
            ) : <span key={c.botschaft} className="chip" style={{ fontSize: 11 }} title={c.formate.join(', ')}>„{c.botschaft}“ · {c.anzahl}×</span>)}
          </div>
        )}
      </div>

      <div style={{ fontSize: 12.5, marginTop: 10 }}>
        <div style={{ fontWeight: 700, marginBottom: 4 }}>Kundenfotos ({a.fotos.length})</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px,1fr))', gap: 8 }}>
          {a.fotos.map(p => (
            <div key={p.id} style={{ border: `1px solid ${p.freigabe.status === 'gesperrt' ? '#b91c1c' : 'var(--line)'}`, borderRadius: 8, overflow: 'hidden', background: '#fff' }}>
              <img src={p.bild_url} alt="" style={{ width: '100%', height: 80, objectFit: 'cover', display: 'block', opacity: p.freigabe.status === 'gesperrt' ? 0.5 : 1 }} />
              <div style={{ padding: 5, display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={p.klein ? chip('#fee2e2', '#991b1b') : chip('#f0efea', '#555')}>{p.breite ? `${p.breite}×${p.hoehe}` : '?'}{p.klein ? ' · klein' : ''}</span>
                <span style={FREIGABE_CHIP[p.freigabe.status]}>{p.freigabe.text}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function MotivKarte({ m, i, fotos, jobId, faehig, setMotiv, gewaehlt, onWahl, setFeld, vorschau, busy, onVorschau }) {
  const nutzbar = fotos.filter(p => p.freigabe.status !== 'gesperrt');
  const benefits = [0, 1, 2].map(j => (m.benefits || [])[j] || '');
  const kacheln = [0, 1, 2, 3, 4, 5].map(j => (m.kacheln || [])[j] || { titel: '', zusatz: '' });
  const foto = fotos.find(p => p.id === m.bildwahl);
  return (
    <div style={{ border: gewaehlt ? '2px solid #1b3f80' : '1px solid var(--line)', borderRadius: 10, padding: 12, background: '#fff' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 700, fontSize: 13 }}>
          <input type="checkbox" checked={gewaehlt} onChange={e => onWahl(e.target.checked)} /> Motiv {i + 1}{m.idee ? `: ${m.idee}` : ''}
        </label>
        <button className="btn-ghost btn-sm" onClick={onVorschau} disabled={busy}>{busy ? '…' : '👁 Vorschau 1:1'}</button>
      </div>
      <div style={{ display: 'flex', gap: 6, margin: '8px 0' }}>
        {VORLAGEN.map(v => (
          <button key={v.k} type="button" title={v.sub} onClick={() => setFeld('vorlage', v.k)}
            style={{ flex: 1, fontSize: 11.5, padding: '5px 6px', borderRadius: 7, cursor: 'pointer', border: m.vorlage === v.k ? '2px solid #1b3f80' : '1px solid var(--line)', background: m.vorlage === v.k ? '#eef3ff' : '#fff' }}>{v.l}</button>
        ))}
      </div>
      <Feld l="Überschrift (*Wort* = Akzentfarbe)" v={m.ueberschrift} on={v => setFeld('ueberschrift', v)} />
      <Feld l="Unterzeile" v={m.unterzeile} on={v => setFeld('unterzeile', v)} />
      {m.vorlage !== 'kacheln' ? (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
          {benefits.map((b, j) => <Feld key={j} l={`Häkchen ${j + 1}`} v={b} on={v => setFeld('benefits', benefits.map((x, k) => k === j ? v : x))} />)}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          {kacheln.map((k, j) => <Feld key={j} l={`Kachel ${j + 1}`} v={k.titel} on={v => setFeld('kacheln', kacheln.map((x, n) => n === j ? { ...x, titel: v } : x).filter(x => x.titel))} />)}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <Feld l="Fußzeile" v={m.fusszeile} on={v => setFeld('fusszeile', v)} />
        <Feld l="Button (4:5 + Story)" v={m.button} on={v => setFeld('button', v)} />
      </div>
      {m.vorlage === 'foto_oben' && (
        <BildquelleWahl m={m} fotos={nutzbar} foto={foto} jobId={jobId} faehig={faehig} setMotiv={setMotiv} />
      )}
      {foto && (m.bildquelle || 'original') !== 'ki' && foto.freigabe.status !== 'ok' && <div style={{ ...chip('#fee2e2', '#991b1b'), marginTop: 6 }}>Foto: {foto.freigabe.text}. Wird mit rotem Banner gerendert und ist nicht versendbar.</div>}
      {(m.hinweise || []).length > 0 && (
        <ul style={{ fontSize: 11.5, color: '#92400e', margin: '8px 0 0', paddingLeft: 16 }}>{m.hinweise.map((h, j) => <li key={j}>{h}</li>)}</ul>
      )}
      {vorschau?.bild && <img src={vorschau.bild} alt="Vorschau" style={{ width: '100%', marginTop: 8, borderRadius: 6, border: '1px solid var(--line)' }} />}
    </div>
  );
}

function Feld({ l, v, on }) {
  return (
    <label className="field" style={{ fontSize: 12, marginBottom: 4 }}>
      <span>{l}</span>
      <input type="text" value={v || ''} onChange={e => on(e.target.value)} />
    </label>
  );
}

// Galerie: Texte eines Eigene-Anzeige-Creatives ändern und alle 3 Formate neu rendern.
export function EigeneAnzeigeBearbeiten({ creative, onDone }) {
  const [m, setM] = useState(creative.render_spec?.motiv || {});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function speichern() {
    setBusy(true); setErr('');
    try { await api(`/creatives/${creative.id}/eigene-anzeige`, { method: 'PATCH', body: { motiv: m, alle_formate: true } }); onDone?.(true); }
    catch (e) { setErr(e.body?.error || e.message); }
    finally { setBusy(false); }
  }
  const benefits = [0, 1, 2].map(j => (m.benefits || [])[j] || '');
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#0006', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => onDone?.(false)}>
      <div style={{ background: '#fff', borderRadius: 12, padding: 16, width: 520, maxWidth: '94vw' }} onClick={e => e.stopPropagation()}>
        <strong>Texte ändern (alle 3 Formate)</strong>
        {err && <div className="alert alert-error" style={{ margin: '8px 0' }}>{err}</div>}
        <Feld l="Überschrift" v={m.ueberschrift} on={v => setM(p => ({ ...p, ueberschrift: v }))} />
        <Feld l="Unterzeile" v={m.unterzeile} on={v => setM(p => ({ ...p, unterzeile: v }))} />
        {m.vorlage !== 'kacheln' && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
          {benefits.map((b, j) => <Feld key={j} l={`Häkchen ${j + 1}`} v={b} on={v => setM(p => ({ ...p, benefits: benefits.map((x, k) => k === j ? v : x) }))} />)}
        </div>}
        <Feld l="Fußzeile" v={m.fusszeile} on={v => setM(p => ({ ...p, fusszeile: v }))} />
        <Feld l="Button" v={m.button} on={v => setM(p => ({ ...p, button: v }))} />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
          <button className="btn-ghost" onClick={() => onDone?.(false)}>Abbrechen</button>
          <button className="btn-primary" disabled={busy} onClick={speichern}>{busy ? 'Rendert …' : 'Speichern & neu rendern'}</button>
        </div>
      </div>
    </div>
  );
}

const QUELLEN = [
  { k: 'original', l: 'Kundenfoto', sub: 'unverändert' },
  { k: 'verbessert', l: 'Kundenfoto verbessert', sub: 'Upscale, Entrauschen, Licht; Personen unverändert' },
  { k: 'ki', l: 'KI-Bild ohne Text', sub: 'Szene aus Stelle und Branche, keine echten Personen' },
];

function BildquelleWahl({ m, fotos, foto, jobId, faehig, setMotiv }) {
  const quelle = m.bildquelle || 'original';
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [info, setInfo] = useState(null);
  const [vorschlaege, setVorschlaege] = useState([]);

  async function verbessern() {
    if (!m.bildwahl) return;
    setBusy('verb'); setErr('');
    try {
      const r = await api('/creatives/v2/eigene-anzeige/foto-verbessern', { method: 'POST', body: { job_id: jobId, foto_id: m.bildwahl, freistellen: true } });
      setInfo(r); setMotiv({ bild_verbessert_url: r.url });
    } catch (e) { setErr(e.body?.error || e.message); }
    finally { setBusy(''); }
  }
  async function szenenVorschlaege() {
    setBusy('vor'); setErr('');
    try { const r = await api('/creatives/v2/motiv-vorschlaege', { method: 'POST', body: { job_id: jobId } }); setVorschlaege(r.motive || []); }
    catch (e) { setErr(e.body?.error || e.message); }
    finally { setBusy(''); }
  }
  async function kiBild() {
    setBusy('ki'); setErr('');
    try { const r = await api('/creatives/v2/eigene-anzeige/ki-bild', { method: 'POST', body: { job_id: jobId, szene: m.szene || '' } }); setMotiv({ ki_bild_url: r.url, szene: r.szene }); }
    catch (e) { setErr(e.body?.error || e.message); }
    finally { setBusy(''); }
  }

  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 8, margin: '6px 0' }}>
      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Bildquelle</div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        {QUELLEN.map(q => {
          const aus = q.k === 'ki' && faehig.ki_bilder === false;
          return (
            <button key={q.k} type="button" disabled={aus} title={aus ? 'KI-Bilder sind für diesen Kunden deaktiviert.' : q.sub}
              onClick={() => setMotiv({ bildquelle: q.k })}
              style={{ flex: 1, fontSize: 11.5, padding: '5px 6px', borderRadius: 7, cursor: aus ? 'not-allowed' : 'pointer', opacity: aus ? 0.5 : 1,
                border: quelle === q.k ? '2px solid #1b3f80' : '1px solid var(--line)', background: quelle === q.k ? '#eef3ff' : '#fff' }}>{q.l}</button>
          );
        })}
      </div>
      {err && <div className="alert alert-error" style={{ margin: '0 0 6px', fontSize: 12 }}>{err}</div>}

      {quelle !== 'ki' && (
        <label className="field" style={{ fontSize: 12 }}>
          <span>Foto</span>
          <select value={m.bildwahl || ''} onChange={e => { setMotiv({ bildwahl: e.target.value || null, bild_verbessert_url: null }); setInfo(null); }}>
            <option value="">— kein Foto —</option>
            {fotos.map(p => <option key={p.id} value={p.id}>{p.label || p.id.slice(0, 8)} · {p.breite || '?'}px · {p.freigabe.text}</option>)}
          </select>
        </label>
      )}

      {quelle === 'verbessert' && foto && (
        <div style={{ marginTop: 6 }}>
          <button type="button" className="btn-ghost btn-sm" disabled={busy === 'verb'} onClick={verbessern}>
            {busy === 'verb' ? 'Verbessere …' : m.bild_verbessert_url ? '↻ Neu verbessern' : '✨ Foto verbessern'}
          </button>
          {!faehig.freistellen && <span style={{ fontSize: 11, color: 'var(--ink-3)', marginLeft: 8 }}>Freistellen derzeit nicht verfügbar.</span>}
          {m.bild_verbessert_url && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 6 }}>
              <figure style={{ margin: 0 }}><img src={foto.bild_url} alt="Vorher" style={{ width: '100%', height: 130, objectFit: 'cover', borderRadius: 6 }} /><figcaption style={{ fontSize: 11, textAlign: 'center' }}>Vorher (Original bleibt in der Akte)</figcaption></figure>
              <figure style={{ margin: 0 }}><img src={m.bild_verbessert_url} alt="Nachher" style={{ width: '100%', height: 130, objectFit: 'cover', borderRadius: 6 }} /><figcaption style={{ fontSize: 11, textAlign: 'center' }}>Nachher</figcaption></figure>
            </div>
          )}
          {info && <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 4 }}>{info.schritte.join(' · ')}{info.hinweis ? ` — ${info.hinweis}` : ''}</div>}
          {!m.bild_verbessert_url && <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 4 }}>Ohne Klick wird beim Rendern automatisch verbessert.</div>}
        </div>
      )}

      {quelle === 'ki' && (
        <div>
          <label className="field" style={{ fontSize: 12 }}>
            <span>Szene (wird textfrei erzeugt: kein Text, keine Schrift, kein Logo)</span>
            <textarea rows={2} value={m.szene || ''} onChange={e => setMotiv({ szene: e.target.value, ki_bild_url: null })} placeholder="z. B. Monteur prüft Klimagerät auf einem Flachdach, Morgenlicht" />
          </label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '4px 0' }}>
            <button type="button" className="btn-ghost btn-sm" disabled={busy === 'vor'} onClick={szenenVorschlaege}>{busy === 'vor' ? 'Lädt …' : 'Szenen-Vorschläge (V2)'}</button>
            <button type="button" className="btn-ghost btn-sm" disabled={busy === 'ki'} onClick={kiBild}>{busy === 'ki' ? 'Erzeuge Bild …' : m.ki_bild_url ? '↻ Neues KI-Bild' : '🖼 KI-Bild erzeugen (1 Bild)'}</button>
          </div>
          {vorschlaege.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
              {vorschlaege.map((v, j) => <button key={j} type="button" className="btn-ghost btn-sm" style={{ textAlign: 'left', fontSize: 11.5 }} onClick={() => setMotiv({ szene: v, ki_bild_url: null })}>{v}</button>)}
            </div>
          )}
          {m.ki_bild_url && <img src={m.ki_bild_url} alt="KI-Bild" style={{ width: '100%', borderRadius: 6, marginTop: 4 }} />}
          <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 4 }}>KI-Bild: kein Freigabe-Banner. Vor Versand prüfen, dass keine Schrift im Bild entstanden ist.</div>
        </div>
      )}
    </div>
  );
}

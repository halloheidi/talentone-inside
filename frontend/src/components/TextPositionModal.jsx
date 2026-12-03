import { useEffect, useRef, useState, useCallback } from 'react';
import Modal from './Modal.jsx';
import { api } from '../lib/api.js';

// Dialog „Text anpassen": verschiebt die Textblöcke eines Sharp-gerenderten
// Creatives (Layout-Vorlagen A/B + Strikt). Drag pro Block + Größen-Slider,
// Snap-Linien (Zentrum/Drittel/Ränder), Safe-Zone-Markierung (9:16). Beim
// Speichern rendert das Backend die Textebene exakt neu (PATCH /text-positionen).

const ASPECT = { quadrat: '1 / 1', feed: '4 / 5', story: '9 / 16' };
const CANVAS_W = 1080;
// Basis-Schriftgrade je Block (== text-bloecke.js), fürs Proxy-Rendering.
const BASE_FONT = {
  'layout:A': { hook: 52, stelle: 150, pill: 30 },
  'layout:B': { textblock: 76, stelle: 120, pill: 30 },
  strikt: { hook: 96 },
};
const SNAP = 0.018; // Snap-Toleranz (Anteil)
// Strikt-Hook: Renderer-Startschriftgrad je Format (== text-overlay.js).
const STRIKT_HOOK_FONT = { quadrat: 96, feed: 104, story: 120 };

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function ueberlappt(a, b) { return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h; }

export default function TextPositionModal({ open, creative, onClose, onSaved }) {
  const [data, setData] = useState(null);      // Server-Antwort (bloecke, slots, …)
  const [pos, setPos] = useState({});          // { key: {x,y,scale} }
  const [sel, setSel] = useState(null);        // aktiver Block-Key
  const [guides, setGuides] = useState({ vx: [], hy: [] });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [gesichtVerdeckt, setGesichtVerdeckt] = useState(false);
  const stageRef = useRef(null);
  const hookRef = useRef(null);
  const stageWRef = useRef(480);

  useEffect(() => {
    if (!open || !creative) return;
    setError(''); setData(null); setPos({}); setSel(null); setGuides({ vx: [], hy: [] });
    setLoading(true);
    api(`/creatives/${creative.id}/text-bloecke`)
      .then(d => {
        setData(d);
        const p = {};
        for (const b of d.bloecke) {
          const cur = d.positionen[b.key] || d.defaults[b.key] || { x: 0.05, y: 0.1, scale: 1 };
          p[b.key] = { x: cur.x, y: cur.y, scale: cur.scale ?? 1 };
        }
        setPos(p);
        setSel(d.bloecke[0]?.key || null);
      })
      .catch(e => setError(e.message || String(e)))
      .finally(() => setLoading(false));
  }, [open, creative]);

  const catKey = data ? (data.kind === 'layout' ? `layout:${data.vorlage}` : 'strikt') : null;
  const gesichter = data?.gesichter || [];

  // Gesichter-Check live: echte Proxy-Box des Hooks gegen die erkannten Gesichter.
  useEffect(() => {
    if (!gesichter.length || !hookRef.current || !stageRef.current) { setGesichtVerdeckt(false); return; }
    const st = stageRef.current.getBoundingClientRect();
    const r = hookRef.current.getBoundingClientRect();
    const box = { x: (r.left - st.left) / st.width, y: (r.top - st.top) / st.height, w: r.width / st.width, h: r.height / st.height };
    setGesichtVerdeckt(gesichter.some(g => ueberlappt(box, g)));
  });
  const meta = data?.positionen || {};   // enthält w/align je Block
  const safe = data?.safe || { top: 0.04, bottom: 0.04 };
  // Stil-Spec kommt aus creative-ci.js (Server) — eine Quelle für Vorschau + Render.
  const stil = data?.stil || { fill: data?.accent || '#e2001a', ink: '#ffffff', titleShadow: '0 2px 8px rgba(0,0,0,0.45)', dimAlpha: 0, scrimTop: 0.55, scrimBottom: data?.kind === 'layout' ? 0.72 : 0 };

  const startDrag = useCallback((key, e) => {
    if (!stageRef.current) return;
    e.preventDefault();
    setSel(key);
    const rect = stageRef.current.getBoundingClientRect();
    stageWRef.current = rect.width;
    const w = (meta[key]?.w) || 0.8;
    const startPoint = e.touches?.[0] || e;
    const cur = pos[key] || { x: 0.05, y: 0.1 };
    // Greif-Offset innerhalb des Blocks (in Anteilen der Bühne)
    const offX = (startPoint.clientX - rect.left) / rect.width - cur.x;
    const offY = (startPoint.clientY - rect.top) / rect.height - cur.y;

    const move = (ev) => {
      const point = ev.touches?.[0] || ev;
      let x = (point.clientX - rect.left) / rect.width - offX;
      let y = (point.clientY - rect.top) / rect.height - offY;
      // Snap-Kandidaten X: linker Rand, zentriert, rechter Rand
      const xCand = [0.055, 0.5 - w / 2, 1 - 0.055 - w];
      const yCand = [safe.top, (1 - safe.top - safe.bottom) / 3 + safe.top, 0.5 - 0.06, 1 - safe.bottom - 0.16];
      const vx = [], hy = [];
      for (const c of xCand) if (Math.abs(x - c) < SNAP) { x = c; vx.push(c + w / 2); }
      for (const c of yCand) if (Math.abs(y - c) < SNAP) { y = c; hy.push(y); }
      x = clamp(x, 0, 1 - w);
      y = clamp(y, safe.top, 1 - safe.bottom - 0.05);
      setPos(prev => ({ ...prev, [key]: { ...prev[key], x, y } }));
      setGuides({ vx, hy });
    };
    const stop = () => {
      setGuides({ vx: [], hy: [] });
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', stop);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', stop);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
    window.addEventListener('touchmove', move, { passive: false });
    window.addEventListener('touchend', stop);
  }, [pos, meta, safe]);

  function resetBlock(key) {
    if (!data?.defaults?.[key]) return;
    const d = data.defaults[key];
    setPos(prev => ({ ...prev, [key]: { x: d.x, y: d.y, scale: d.scale ?? 1 } }));
  }

  async function save() {
    setError(''); setSaving(true);
    try {
      const payload = {};
      for (const [k, v] of Object.entries(pos)) payload[k] = { x: v.x, y: v.y, scale: v.scale };
      const res = await api(`/creatives/${creative.id}/text-positionen`, {
        method: 'PATCH', body: { positionen: payload },
      });
      if (onSaved) onSaved(res.creative);
      onClose();
    } catch (err) {
      setError(err.message || String(err));
    } finally { setSaving(false); }
  }

  if (!open || !creative) return null;

  const stageW = stageRef.current?.getBoundingClientRect().width || stageWRef.current || 480;
  const pxFor = (key) => {
    const base = catKey === 'strikt' && key === 'hook'
      ? (STRIKT_HOOK_FONT[data?.format] || 96)
      : ((BASE_FONT[catKey] || {})[key] || 40);
    return base * (pos[key]?.scale || 1) * (stageW / CANVAS_W);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Text anpassen"
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>Abbrechen</button>
          <button type="button" className="btn-primary" onClick={save} disabled={saving || loading || !data}>
            {saving ? 'Rendere neu…' : 'Anwenden'}
          </button>
        </>
      }
    >
      {loading && <p style={{ color: '#5a5955' }}>Lade Textblöcke…</p>}
      {error && <p style={{ color: '#c1272d', fontSize: 13, marginBottom: 10 }}>{error}</p>}

      {data && (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {data.bloecke.map(b => (
              <button key={b.key} type="button"
                onClick={() => setSel(b.key)}
                style={{
                  padding: '5px 12px', borderRadius: 20, fontSize: 13, cursor: 'pointer',
                  border: sel === b.key ? '2px solid #0078ff' : '1px solid #d5d3ce',
                  background: sel === b.key ? '#eaf3ff' : '#fff',
                  fontWeight: sel === b.key ? 700 : 500,
                }}>
                {b.label}
              </button>
            ))}
          </div>

          <div
            ref={stageRef}
            style={{
              position: 'relative', width: '100%', maxWidth: 460, margin: '0 auto',
              aspectRatio: ASPECT[data.format] || '1 / 1',
              background: '#000', borderRadius: 8, overflow: 'hidden',
              userSelect: 'none', touchAction: 'none',
            }}
          >
            {data.base_bild_url && (
              <img src={data.base_bild_url} alt="" draggable={false}
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }} />
            )}
            {/* Regel 1+2: ≤10% Dimmung (nur sehr helle Fotos) + lokale Verläufe oben 35% / unten 25%
                — exakt wie die Renderer (creative-ci.js), keine Vollflächen-Abdunklung. */}
            {stil.dimAlpha > 0 && (
              <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: `rgba(0,0,0,${stil.dimAlpha})` }} />
            )}
            <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: '35%', pointerEvents: 'none',
              background: `linear-gradient(to bottom, rgba(0,0,0,${stil.scrimTop}) 0%, rgba(0,0,0,0) 100%)` }} />
            {stil.scrimBottom > 0 && (
              <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '25%', pointerEvents: 'none',
                background: `linear-gradient(to top, rgba(0,0,0,${stil.scrimBottom}) 0%, rgba(0,0,0,0) 100%)` }} />
            )}

            {/* Safe-Zonen (nur 9:16 relevant sichtbar) */}
            {['story'].includes(data.format) && <>
              <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: `${safe.top * 100}%`,
                background: 'repeating-linear-gradient(45deg, rgba(255,60,60,0.14) 0 8px, transparent 8px 16px)',
                borderBottom: '1px dashed rgba(255,80,80,0.7)', pointerEvents: 'none' }} />
              <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: `${safe.bottom * 100}%`,
                background: 'repeating-linear-gradient(45deg, rgba(255,60,60,0.14) 0 8px, transparent 8px 16px)',
                borderTop: '1px dashed rgba(255,80,80,0.7)', pointerEvents: 'none' }} />
            </>}

            {/* Snap-Hilfslinien */}
            {guides.vx.map((x, i) => (
              <div key={`v${i}`} style={{ position: 'absolute', top: 0, bottom: 0, left: `${x * 100}%`,
                width: 1, background: 'rgba(0,180,255,0.9)', pointerEvents: 'none' }} />
            ))}
            {guides.hy.map((y, i) => (
              <div key={`h${i}`} style={{ position: 'absolute', left: 0, right: 0, top: `${y * 100}%`,
                height: 1, background: 'rgba(0,180,255,0.9)', pointerEvents: 'none' }} />
            ))}

            {/* Gesichter-Zonen (Sprachvarianten): Hook soll sie nicht überdecken */}
            {gesichter.map((g, i) => (
              <div key={`g${i}`} title="Gesicht — nicht überdecken" style={{
                position: 'absolute', left: `${g.x * 100}%`, top: `${g.y * 100}%`, width: `${g.w * 100}%`, height: `${g.h * 100}%`,
                border: '2px dashed rgba(255,200,0,0.95)', borderRadius: 6, pointerEvents: 'none', zIndex: 4 }}>
                <span style={{ position: 'absolute', left: 2, top: 2, fontSize: 10, fontWeight: 700, color: '#000',
                  background: 'rgba(255,200,0,0.95)', padding: '0 4px', borderRadius: 3 }}>Gesicht</span>
              </div>
            ))}

            {/* Fester Info-Block unten (Sprachvariante) — nur Anzeige, nicht verschiebbar */}
            {data.unten && <UntenProxy unten={data.unten} format={data.format} stil={stil} scale={stageW / CANVAS_W} safeBottom={safe.bottom} />}

            {/* Block-Proxies */}
            {data.bloecke.map(b => {
              const p = pos[b.key]; if (!p) return null;
              const m = meta[b.key] || { w: 0.8, align: 'left' };
              const isSel = sel === b.key;
              const txt = String(data.slots?.[b.key] || '');
              return (
                <div key={b.key}
                  ref={b.key === 'hook' ? hookRef : undefined}
                  onMouseDown={(e) => startDrag(b.key, e)}
                  onTouchStart={(e) => startDrag(b.key, e)}
                  style={{
                    position: 'absolute', left: `${p.x * 100}%`, top: `${p.y * 100}%`,
                    width: `${m.w * 100}%`, cursor: 'grab',
                    textAlign: m.align || 'left',
                    outline: isSel ? '2px solid #0078ff' : '1px dashed rgba(255,255,255,0.55)',
                    outlineOffset: 2, borderRadius: 4, zIndex: isSel ? 6 : 5,
                  }}>
                  <ProxyText blockKey={b.key} catKey={catKey} text={txt}
                    stil={stil} px={pxFor(b.key)} align={m.align || 'left'} textStil={data.text_stil} />
                </div>
              );
            })}
          </div>

          {gesichtVerdeckt && (
            <div style={{ marginTop: 10, padding: '8px 12px', borderRadius: 6, background: '#fff4d6', border: '1px solid #f0c040', fontSize: 13 }}>
              ⚠️ Der Hook überdeckt ein Gesicht (gelb markiert). Bitte verschieben oder verkleinern.
            </div>
          )}

          {/* Größen-Slider + Reset für den aktiven Block */}
          {sel && pos[sel] && (
            <div style={{ marginTop: 16 }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                <span style={{ minWidth: 90 }}>Größe „{data.bloecke.find(b => b.key === sel)?.label}"</span>
                <input type="range" min="0.5" max="1.6" step="0.02" value={pos[sel].scale}
                  onChange={e => setPos(prev => ({ ...prev, [sel]: { ...prev[sel], scale: Number(e.target.value) } }))}
                  style={{ flex: 1 }} />
                <span style={{ minWidth: 44, textAlign: 'right', color: '#5a5955', fontVariantNumeric: 'tabular-nums' }}>
                  {Math.round(pos[sel].scale * 100)}%
                </span>
                <button type="button" className="btn-ghost" style={{ fontSize: 12, padding: '3px 8px' }}
                  onClick={() => resetBlock(sel)} title="Diesen Block auf die Vorlagen-Position zurücksetzen">
                  ↺ Vorlage
                </button>
              </label>
              <p style={{ fontSize: 12, color: '#5a5955', marginTop: 10 }}>
                Block anklicken und ziehen zum Verschieben; blaue Linien zeigen Zentrum/Drittel/Ränder.
                {data.format === 'story' && ' Die schraffierten Zonen (oben/unten) sind für Meta-Overlays reserviert — Text bleibt außerhalb.'}
                {' '}Die exakte Darstellung entsteht beim Anwenden serverseitig.
              </p>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

// CSS-Spiegel der Server-Blockstile — Farben/Schatten kommen aus der Stil-Spec
// (creative-ci.js, via API). Keine eigene Farb-/Glow-/Versal-Logik mehr, damit die
// Vorschau denselben Regeln folgt wie der Renderer (nur Position/Größe bleibt Proxy).
// Info-Block unten links (Sprachvariante) — Spiegel von buildUntenHtml in text-overlay.js.
function UntenProxy({ unten, format, stil, scale, safeBottom }) {
  const k = format === 'story' ? 1.15 : format === 'feed' ? 1.05 : 1;
  const f = (v) => `${Math.max(5, v * k * scale)}px`;
  const fill = stil?.fill || '#e2001a', ink = stil?.ink || '#ffffff';
  const punkte = (unten.punkte || []).filter(p => String(p || '').trim()).slice(0, 5);
  return (
    <div style={{ position: 'absolute', left: '5.2%', width: format === 'story' ? '88%' : '64%', bottom: `calc(${safeBottom * 100}% + ${28 * scale}px)`,
      display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 12 * scale, pointerEvents: 'none', zIndex: 3, opacity: 0.9 }}>
      {unten.stelle && <span style={{ background: fill, color: ink, fontWeight: 900, fontSize: f(64), lineHeight: 1.08,
        padding: `${8 * scale}px ${22 * scale}px`, textTransform: 'uppercase', whiteSpace: 'nowrap', maxWidth: '100%', overflow: 'hidden' }}>{unten.stelle}</span>}
      {unten.pill && <span style={{ background: 'rgba(10,10,10,0.78)', color: '#fff', fontWeight: 700, fontSize: f(30),
        padding: `${8 * scale}px ${18 * scale}px`, whiteSpace: 'nowrap', maxWidth: '100%', overflow: 'hidden' }}>{unten.pill}</span>}
      {punkte.length > 0 && <div style={{ color: '#fff', fontWeight: 700, fontSize: f(30), lineHeight: 1.22, textShadow: '0 2px 8px rgba(0,0,0,0.6)' }}>
        {punkte.map((p, i) => <div key={i}><span style={{ color: fill }}>● </span>{p}</div>)}
      </div>}
    </div>
  );
}

function ProxyText({ blockKey, catKey, text, stil, px, align, textStil }) {
  const fill = stil?.fill || '#e2001a';
  const ink = stil?.ink || '#ffffff';
  const titleShadow = stil?.titleShadow || '0 2px 8px rgba(0,0,0,0.45)';
  const common = {
    fontWeight: 900, lineHeight: 1.05,
    fontSize: `${Math.max(6, px)}px`, wordBreak: 'break-word', display: 'inline-block', maxWidth: '100%',
  };
  // Headline-Box (Vorlage A/B hook): Versalien, exakte CI-Füllfarbe + kontrastsichere Textfarbe.
  if (catKey?.startsWith('layout:') && blockKey === 'hook') {
    return (
      <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4, maxWidth: '100%' }}>
        {String(text).replace(/\*/g, '').split('\n').filter(Boolean).map((l, i) => (
          <span key={i} style={{ ...common, textTransform: 'uppercase', background: fill, color: ink,
            padding: '4px 10px', borderRadius: 6, marginLeft: i * 8 }}>{l}</span>
        ))}
      </span>
    );
  }
  // Pill-Badge: Rahmen (A weiß, B CI-Füllfarbe), Versalien — wie .pill im Renderer.
  if (blockKey === 'pill') {
    const borderCol = catKey === 'layout:B' ? fill : 'rgba(255,255,255,0.9)';
    return <span style={{ display: 'inline-block', border: `2px solid ${borderCol}`, color: '#fff', borderRadius: 40,
      padding: '2px 10px', fontSize: `${Math.max(6, px)}px`, fontWeight: 800, letterSpacing: '0.04em',
      textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{String(text).replace(/\*/g, '')}</span>;
  }
  // Stellenbezeichnung (A + B): Weiß, Groß-/Kleinschreibung, dezenter Schatten — KEIN Glow.
  if (blockKey === 'stelle') {
    return <span style={{ ...common, color: '#fff', textShadow: titleShadow, textAlign: align }}>{String(text).replace(/\*/g, '')}</span>;
  }
  // Textblock (B): Versalien in Weiß, *Wort* in CI-Füllfarbe hervorgehoben.
  if (blockKey === 'textblock') {
    const parts = String(text).split('\n');
    return (
      <span style={{ ...common, textTransform: 'uppercase', color: '#fff', textAlign: align }}>
        {parts.map((line, li) => (
          <span key={li} style={{ display: 'block' }}>
            {line.split(/(\*[^*]+\*)/g).filter(Boolean).map((seg, si) => seg.startsWith('*') && seg.endsWith('*')
              ? <em key={si} style={{ color: fill, fontStyle: 'italic' }}>{seg.slice(1, -1)}</em>
              : <span key={si}>{seg}</span>)}
          </span>
        ))}
      </span>
    );
  }
  // Strikt-Hook im Balken-Stil (Sprachvarianten): je Zeile CI-Platte, leicht versetzt.
  if (catKey === 'strikt' && textStil === 'balken') {
    return (
      <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start', gap: px * 0.1, maxWidth: '100%' }}>
        {String(text).replace(/\*/g, '').split('\n').filter(Boolean).map((l, i) => (
          <span key={i} style={{ ...common, lineHeight: 1.06, textTransform: 'uppercase', background: fill, color: ink, whiteSpace: 'nowrap',
            padding: `${px * 0.08}px ${px * 0.23}px`, borderRadius: px * 0.08, marginLeft: i * px * 0.35 }}>{l}</span>
        ))}
      </span>
    );
  }
  // Strikt-Hook: Text in CI-Füllfarbe mit dunklem Schatten (kein Glow).
  return <span style={{ ...common, textTransform: 'uppercase', color: fill, textShadow: '0 2px 8px rgba(0,0,0,0.6)' }}>{String(text).replace(/\*/g, '')}</span>;
}

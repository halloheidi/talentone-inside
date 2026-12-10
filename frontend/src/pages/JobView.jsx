import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { LiegenPause } from '../components/Liegenbleiber.jsx';
import { Link, NavLink, Outlet, useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import PageContainer from '../components/PageContainer.jsx';
import { StellenLaufBadges } from '../components/LaufBadges.jsx';
import { effektiveGarantie, garantieBadge } from '../lib/garantie.js';

const JobContext = createContext(null);
export function useJob() { return useContext(JobContext); }

// Garantie-Badge am Projekt (JobView-Header) — reine Anzeige. Gepflegt wird der Typ
// jetzt im Tab „Vertrag & Status". Einstellung → „· Y von X eingestellt",
// Bewerbungen → „· Y von X Bewerbungen" (eindeutige Personen seit Start).
function ProjektGarantieInline({ projekt, fortschritt }) {
  const eff = effektiveGarantie(projekt);
  if (!eff) return null;
  const erreicht = fortschritt?.erreicht ?? 0;
  const ziel = fortschritt?.ziel ?? eff.ziel;
  return (
    <div style={{
      maxWidth: 340, padding: '6px 10px', borderRadius: 8, fontSize: 12,
      background: '#dcfce7', border: '1px solid #86efac', color: '#166534',
    }}>
      <div style={{ fontWeight: 700 }}>{garantieBadge(eff.art, erreicht, ziel)}</div>
      {eff.art === 'einstellung' && eff.position && (
        <div style={{ marginTop: 2, fontWeight: 400 }}>Position: {eff.position}</div>
      )}
      {eff.art === 'bewerbungen' && fortschritt?.eingaenge != null && fortschritt.eingaenge !== erreicht && (
        <div style={{ marginTop: 2, fontWeight: 400, color: '#3f6212' }}>{fortschritt.eingaenge} Eingänge</div>
      )}
      {eff.pruefen && <div style={{ marginTop: 3, fontWeight: 700, color: '#92400e' }}>⚠️ Garantie prüfen</div>}
    </div>
  );
}

/* ─── Werbekosten-Badge (inline editierbar) ───
   Grün/blau wenn gesetzt, auffälliger gelber Hinweis wenn kein Projekt/leer.
   Klick → Select Kunde/N&W → PATCH /projekte/:id { werbekosten }. */
function WerbekostenBadge({ projekt, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const val = projekt?.werbekosten || null;

  async function setWert(next) {
    if (!projekt) { setEditing(false); return; }
    setBusy(true);
    try {
      const res = await api(`/projekte/${projekt.id}`, { method: 'PATCH', body: { werbekosten: next || null } });
      onSaved?.(res.projekt);
    } catch (err) { console.error('[werbekosten-patch]', err.message); }
    finally { setBusy(false); setEditing(false); }
  }

  if (editing && projekt) {
    return (
      <select
        autoFocus disabled={busy} value={val || ''}
        onChange={e => setWert(e.target.value)}
        onBlur={() => setEditing(false)}
        style={{ fontSize: 12, padding: '4px 8px', borderRadius: 8, border: '1px solid var(--line)' }}
      >
        <option value="">— nicht gesetzt —</option>
        <option value="Kunde">Kunde</option>
        <option value="N&W">N&W</option>
      </select>
    );
  }

  if (!val) {
    const clickable = !!projekt;
    return (
      <span
        role={clickable ? 'button' : undefined} tabIndex={clickable ? 0 : undefined}
        onClick={() => clickable && setEditing(true)}
        onKeyDown={e => { if (clickable && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setEditing(true); } }}
        title={clickable ? 'Klicken zum Setzen' : 'Kein Projekt verknüpft — erst zuordnen'}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6,
          background: '#fef3c7', color: '#92400e', border: '1px solid #fbbf24',
          padding: '4px 12px', borderRadius: 100, fontSize: 12, fontWeight: 600,
          cursor: clickable ? 'pointer' : 'default', whiteSpace: 'nowrap',
        }}
      >⚠️ Werbekosten: nicht gesetzt</span>
    );
  }

  const label = val === 'N&W' ? 'N&W' : val === 'Kunde' ? 'Kunde' : val;
  return (
    <span
      role="button" tabIndex={0}
      onClick={() => setEditing(true)}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEditing(true); } }}
      title="Klicken zum Ändern"
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 6,
        background: '#ecfdf5', color: '#065f46', border: '1px solid #6ee7b7',
        padding: '4px 12px', borderRadius: 100, fontSize: 12, fontWeight: 600,
        cursor: 'pointer', whiteSpace: 'nowrap',
      }}
    >💶 Werbekosten: {label}</span>
  );
}

// Meta-Formatierung (einheitliche Form über alle Seiten)
const fmtEur = (n) => `${(Number(n) || 0).toFixed(2)} €`;
const fmtCtr = (n) => (n == null ? '—' : `${(Number(n) || 0).toFixed(2)} %`);
const fmtCpl = (n) => (n == null ? '—' : fmtEur(n));
const budgetBarColor = (proz) => {
  const p = Number(proz) || 0;
  if (p >= 100) return '#dc2626';
  if (p >= 80) return '#d97706';
  return '#16a34a';
};

/* ─── Meta-Kennzahlen (kompakte Chips) am Job-Header ───
   meta = null|{ hat_meta, spend_monat, cpl, ctr, aktive_lauftage, live, … } */
function MetaChips({ meta }) {
  if (!meta || !meta.hat_meta) {
    return <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>Meta: —</span>;
  }
  const chip = {
    display: 'inline-flex', alignItems: 'center', gap: 4,
    background: '#f0f9ff', color: '#075985', border: '1px solid #bae6fd',
    padding: '3px 10px', borderRadius: 100, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap',
  };
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      <span style={chip}>Spend Monat {fmtEur(meta.spend_monat)}</span>
      <span style={chip}>CPL {fmtCpl(meta.cpl)}</span>
      <span style={chip}>CTR {fmtCtr(meta.ctr)}</span>
      <span style={chip}>{meta.aktive_lauftage == null ? '—' : meta.aktive_lauftage} akt. Lauftage</span>
      {meta.live && (
        <span style={{
          display: 'inline-flex', alignItems: 'center', gap: 5,
          background: '#dcfce7', color: '#166534', border: '1px solid #86efac',
          padding: '3px 10px', borderRadius: 100, fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap',
        }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#16a34a' }} />live
        </span>
      )}
    </span>
  );
}

/* ─── Monatsbudget (inline editierbar) + Fortschrittsbalken ───
   Speichert PATCH /projekte/:id { monatsbudget_euro } (leer → null), lädt danach neu. */
function MonatsbudgetInput({ projekt, meta, onSaved }) {
  const [val, setVal] = useState(projekt?.monatsbudget_euro ?? '');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setVal(projekt?.monatsbudget_euro ?? ''); }, [projekt?.id, projekt?.monatsbudget_euro]);

  async function save() {
    if (!projekt) return;
    const raw = String(val).trim();
    const next = raw === '' ? null : (Number(raw) || 0);
    if ((projekt.monatsbudget_euro ?? null) === next) return;
    setBusy(true);
    try {
      await api(`/projekte/${projekt.id}`, { method: 'PATCH', body: { monatsbudget_euro: next } });
      await onSaved?.();
    } catch (err) { console.error('[monatsbudget-patch]', err.message); }
    finally { setBusy(false); }
  }

  const hasBudget = meta && Number(meta.budget) > 0;
  const proz = hasBudget ? (Number(meta.budget_prozent) || 0) : 0;

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--ink-3)' }}
        title={projekt ? 'Monatsbudget am Projekt' : 'Kein Projekt verknüpft'}>
        Monatsbudget (€)
        <input
          type="number" min="0" step="1" value={val} disabled={!projekt || busy}
          onChange={e => setVal(e.target.value)} onBlur={save}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          style={{ width: 90, fontSize: 12, padding: '4px 8px', borderRadius: 8, border: '1px solid var(--line)' }}
        />
      </label>
      {hasBudget && (
        <span title={`${fmtEur(meta.spend_monat)} / ${fmtEur(meta.budget)}`}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 140 }}>
          <span style={{ position: 'relative', width: 90, height: 8, borderRadius: 100, background: '#e5e7eb', overflow: 'hidden' }}>
            <span style={{
              position: 'absolute', left: 0, top: 0, bottom: 0,
              width: `${Math.min(100, proz)}%`, background: budgetBarColor(proz),
            }} />
          </span>
          <span style={{ fontSize: 12, fontWeight: 600, color: budgetBarColor(proz) }}>{Math.round(proz)} %</span>
        </span>
      )}
    </span>
  );
}

/* ─── Projekt-Zuordnungs-Dropdown ───
   Optionen lazy aus GET /projekte?kunde_id=<job.kunde_id>. Auswahl → onRelink(id|null). */
function ProjektZuordnung({ job, projekt, onRelink }) {
  const [options, setOptions] = useState(null);
  const [busy, setBusy] = useState(false);
  const kundeId = job?.kunde_id;

  function ensureOptions() {
    if (options !== null || !kundeId) return;
    api(`/projekte?kunde_id=${kundeId}`)
      .then(r => setOptions(r.projekte || []))
      .catch(() => setOptions([]));
  }

  async function onChange(e) {
    const v = e.target.value;
    if ((v || null) === (projekt?.id || null)) return;
    setBusy(true);
    try { await onRelink(v || null); }
    catch (err) { console.error('[relink]', err.message); }
    finally { setBusy(false); }
  }

  return (
    <select
      value={projekt?.id || ''}
      disabled={busy || !kundeId}
      onFocus={ensureOptions}
      onMouseDown={ensureOptions}
      onChange={onChange}
      title={kundeId ? 'Projekt manuell zuordnen / korrigieren' : 'Kein Kunde am Job'}
      style={{ fontSize: 12, padding: '4px 8px', borderRadius: 8, border: '1px solid var(--line)', maxWidth: 240 }}
    >
      <option value="">— kein Projekt —</option>
      {projekt && !(options || []).some(o => o.id === projekt.id) && (
        <option value={projekt.id}>{projekt.projekt || projekt.gesuchte_positionen || 'Projekt'}</option>
      )}
      {(options || []).map(o => (
        <option key={o.id} value={o.id}>
          {(o.projekt || o.gesuchte_positionen || 'Projekt')}{o.status ? ` · ${STATUS_LABELS[o.status] || o.status}` : ''}
        </option>
      ))}
    </select>
  );
}

/* ─── Projekt-Kommentare (einklappbar) ───
   Zeigt/erlaubt Kommentare am verknüpften Projekt (talentone_kommentare.projekt_id),
   inkl. @-Erwähnungen — dieselbe Mechanik wie in ProjekteOverview. */
function ProjektKommentare({ projekt, team, defaultAutor }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [kommentare, setKommentare] = useState([]);
  const [text, setText] = useState('');
  const [autor, setAutor] = useState(defaultAutor || '');
  const [posting, setPosting] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const textRef = useRef(null);
  const projektId = projekt?.id || null;

  useEffect(() => { setAutor(defaultAutor || ''); }, [defaultAutor]);

  useEffect(() => {
    if (!open || !projektId) return;
    setLoading(true);
    api(`/projekte/${projektId}/kommentare`)
      .then(r => setKommentare(r.kommentare || []))
      .catch(() => setKommentare([]))
      .finally(() => setLoading(false));
  }, [open, projektId]);

  function onChange(e) {
    const v = e.target.value;
    setText(v);
    const m = v.slice(0, e.target.selectionStart).match(/@(\w*)$/);
    if (m) { setMentionQuery(m[1]); setMentionOpen(true); }
    else setMentionOpen(false);
  }

  function insertMention(name) {
    const el = textRef.current;
    if (!el) return;
    const pos = el.selectionStart;
    const before = text.slice(0, pos).replace(/@\w*$/, '');
    const after = text.slice(pos);
    setText(`${before}@${name} ${after}`);
    setMentionOpen(false);
    requestAnimationFrame(() => {
      el.focus();
      const newPos = before.length + name.length + 2;
      el.setSelectionRange(newPos, newPos);
    });
  }

  function extractMentions(s) {
    return team.map(m => m.name).filter(n => s.includes('@' + n));
  }

  async function submit() {
    if (!text.trim() || posting || !projektId) return;
    setPosting(true);
    try {
      const res = await api(`/projekte/${projektId}/kommentare`, {
        method: 'POST',
        body: { text: text.trim(), erwaehnungen: extractMentions(text), autor: autor.trim() || 'Mitarbeiter' },
      });
      setKommentare(prev => [res.kommentar, ...prev]);
      setText('');
    } catch (err) { alert(`Speichern fehlgeschlagen: ${err.message}`); }
    finally { setPosting(false); }
  }

  const filteredTeam = team.filter(m => m.name.toLowerCase().includes(mentionQuery.toLowerCase()));

  function highlightText(s) {
    if (!s) return null;
    if (!team.length) return s;
    const parts = [];
    let last = 0;
    const re = new RegExp('@(' + team.map(m => m.name.replace(/[.\\+*?()|[\]{}^$]/g, '\\$&')).join('|') + ')', 'g');
    let m;
    while ((m = re.exec(s)) !== null) {
      if (m.index > last) parts.push(s.slice(last, m.index));
      parts.push(<span key={m.index} className="mention-chip">{m[0]}</span>);
      last = m.index + m[0].length;
    }
    if (last < s.length) parts.push(s.slice(last));
    return parts;
  }

  return (
    <div style={{ marginBottom: 12, border: '1px solid var(--line, #ececea)', borderRadius: 10, background: '#fff' }}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        style={{
          display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
          background: 'transparent', border: 'none', padding: '10px 14px', cursor: 'pointer',
          fontSize: 13, fontWeight: 700, color: 'var(--ink-1, #333)',
        }}
      >
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        💬 Projekt-Kommentare
        {open && projektId && !loading && <span style={{ fontWeight: 500, color: 'var(--ink-3)' }}>({kommentare.length})</span>}
      </button>

      {open && (
        <div style={{ padding: '0 14px 14px' }}>
          {!projektId ? (
            <div style={{ fontSize: 12.5, color: 'var(--ink-3, #666)', padding: '4px 0 2px' }}>
              Kein Projekt verknüpft — zum Kommentieren erst ein Projekt zuordnen.
            </div>
          ) : (
            <>
              <div style={{ position: 'relative', marginBottom: 12 }}>
                <input
                  className="cell-input" placeholder="Dein Name" value={autor}
                  onChange={e => setAutor(e.target.value)}
                  style={{ marginBottom: 6, fontSize: 12, width: '100%' }}
                />
                <textarea
                  ref={textRef} className="cell-input" rows={3}
                  placeholder="Neuer Kommentar — @Name für Erwähnung"
                  value={text} onChange={onChange}
                  style={{ width: '100%' }}
                />
                {mentionOpen && filteredTeam.length > 0 && (
                  <div className="mention-dropdown">
                    {filteredTeam.map(m => (
                      <button key={m.name} type="button" onClick={() => insertMention(m.name)} className="mention-option">
                        <strong>{m.name}</strong> <span className="muted">{m.email}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                  <button className="btn-primary btn-sm" onClick={submit} disabled={!text.trim() || posting}>
                    {posting ? 'Speichere…' : 'Kommentar speichern'}
                  </button>
                </div>
              </div>

              {loading ? (
                <div style={{ fontSize: 12.5, color: 'var(--ink-3)' }}>Lade Kommentare…</div>
              ) : kommentare.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--ink-3)' }}>Noch keine Kommentare.</div>
              ) : (
                <div className="kommentar-list">
                  {kommentare.map(k => (
                    <div key={k.id} className="kommentar-item">
                      <div className="kommentar-meta">
                        <strong>{k.autor || 'Unbekannt'}</strong>
                        <span className="muted"> · {new Date(k.created_at).toLocaleString('de-DE')}</span>
                      </div>
                      <div className="kommentar-text">{highlightText(k.text)}</div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const TABS = [
  { to: 'stelle', label: 'Stelle' },
  { to: 'vertrag', label: 'Vertrag & Status' },
  { to: 'bewerber', label: 'Bewerber' },
  { to: 'creatives', label: 'Creatives' },
  { to: 'adcopies', label: 'Ad Copies' },
  { to: 'funnel', label: 'Funnel' },
  { to: 'export', label: 'Freigabe & Go-Live' },
  { to: 'meta', label: 'Meta' },
];

// Icons für die eingeklappte Stellen-Sidebar (<1100px nur Icon + Tooltip).
const JOB_NAV_ICON = {
  stelle: '📋', vertrag: '🤝', bewerber: '👥', creatives: '🎨',
  'creatives-v2': '🎨', reel: '🎬', adcopies: '✍️', funnel: '🧭', export: '🚀', meta: '📣',
};

const STATUS_LABELS = {
  vorbereitung: 'Vorbereitung',
  kickoff_vereinbart: 'Kick-Off vereinbart',
  onboarding: 'Onboarding',
  golive_vereinbart: 'Go-Live vereinbart',
  warte_auf_go: 'Warte auf Go!',
  feedbackschleife: 'Feedbackschleife',
  go: 'Go',
  live: 'Live',
  pausiert: 'Pausiert',
  hold: 'Hold',
  abgeschlossen: 'Abgeschlossen',
  abgebrochen: 'Abgebrochen',
};

function UebertragenButton({ jobId, onCreated }) {
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const res = await api(`/jobs/${jobId}/create-projekt`, { method: 'POST' });
      onCreated?.(res.projekt);
    } catch (err) { alert(err.message); }
    finally { setBusy(false); }
  }
  return (
    <button
      type="button" onClick={run} disabled={busy}
      style={{
        background: '#eff6ff', color: '#1e40af',
        border: '1px dashed #93c5fd', borderRadius: 8,
        padding: '6px 12px', fontSize: 12, fontWeight: 600, cursor: busy ? 'default' : 'pointer',
      }}
      title="Für diesen Job ein Projekt in der Übersicht anlegen"
    >
      {busy ? '…' : '➕ In Projektübersicht übertragen'}
    </button>
  );
}

// Vertragsart-Pill: „Kampagne 30 Tage" / „Abo 6 Monate" / „Abo Open End".
function VertragsartPill({ projekt }) {
  if (!projekt?.vertragsmodell) return null;
  const m = projekt.vertragsmodell;
  let text;
  if (m === 'abo') {
    text = projekt.laufzeit_wert == null ? 'Abo Open End' : `Abo ${projekt.laufzeit_wert} ${projekt.laufzeit_einheit === 'tage' ? 'Tage' : 'Monate'}`;
  } else {
    text = projekt.laufzeit_wert == null ? 'Kampagne' : `Kampagne ${projekt.laufzeit_wert} ${projekt.laufzeit_einheit === 'monate' ? 'Monate' : 'Tage'}`;
  }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#eef2ff', color: '#3730a3', border: '1px solid #c7d2fe', padding: '4px 12px', borderRadius: 100, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
      📄 {text}
    </span>
  );
}

function StatusBadge({ projekt, laufzeit }) {
  if (!projekt) return null;
  const status = projekt.status;
  if (status === 'live') {
    const start = projekt.start_phase1 || projekt.live_seit;
    // Laufzeit-Info aus laufzeitStatus (Vertragsfenster): Kampagne „Tag X von Y",
    // Abo fix „Monat X von Y", Abo Open End „X Tage online".
    let tagInfo = '';
    if (laufzeit) {
      if (laufzeit.modell === 'abo' && laufzeit.soll == null) {
        if (laufzeit.online_tage != null) tagInfo = ` — ${laufzeit.online_tage} Tage online`;
      } else if (laufzeit.verbraucht != null && laufzeit.soll != null) {
        tagInfo = laufzeit.modell === 'abo' ? ` — Monat ${laufzeit.verbraucht} von ${laufzeit.soll}` : ` — Tag ${laufzeit.verbraucht} von ${laufzeit.soll}`;
      }
    } else if (start) {
      const t = Math.floor((Date.now() - new Date(start).getTime()) / 86400000);
      tagInfo = ` — Tag ${t} von 30`;
    }
    const color = start ? (
      (Math.floor((Date.now() - new Date(start).getTime()) / 86400000) >= 28) ? '#dc2626'
      : (Math.floor((Date.now() - new Date(start).getTime()) / 86400000) >= 20) ? '#f59e0b'
      : '#16a34a'
    ) : '#16a34a';
    // Sub-Status Kampagnen-Update-Feedback (Status bleibt live)
    const sub = projekt.update_feedback_status;
    const subBadge = sub === 'offen'
      ? { text: '📬 Update-Feedback offen', bg: '#fef3c7', fg: '#92400e' }
      : sub === 'ueberarbeitung'
        ? { text: '🔄 Update-Überarbeitung', bg: '#ffedd5', fg: '#9a3412' }
        : null;
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{
          display: 'inline-flex', alignItems: 'center', gap: 6,
          background: color, color: '#fff',
          padding: '4px 12px', borderRadius: 100,
          fontSize: 12, fontWeight: 600,
        }}>🟢 LIVE{start ? ` seit ${new Date(start).toLocaleDateString('de-DE')}` : ''}{tagInfo}</span>
        {subBadge && (
          <span style={{
            display: 'inline-flex', alignItems: 'center', gap: 6,
            background: subBadge.bg, color: subBadge.fg,
            padding: '4px 12px', borderRadius: 100,
            fontSize: 12, fontWeight: 600,
          }}>{subBadge.text}</span>
        )}
      </span>
    );
  }
  const label = STATUS_LABELS[status] || status;
  const isFeedback = status === 'feedbackschleife';
  const isGo = status === 'go';
  const bg = isFeedback ? '#fef3c7' : isGo ? '#dcfce7' : '#e0f2fe';
  const fg = isFeedback ? '#92400e' : isGo ? '#166534' : '#1e40af';
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 6,
      background: bg, color: fg,
      padding: '4px 12px', borderRadius: 100,
      fontSize: 12, fontWeight: 600,
    }}>{label}</span>
  );
}

function ArbeitshinweiseInline({ job, onSaved }) {
  const [value, setValue] = useState(job.arbeitshinweise || '');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const timerRef = useRef(null);

  useEffect(() => { setValue(job.arbeitshinweise || ''); }, [job.arbeitshinweise, job.id]);

  function scheduleSave(newVal) {
    setValue(newVal);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(async () => {
      setSaving(true);
      try {
        const trimmed = newVal.trim();
        const res = await api(`/jobs/${job.id}`, { method: 'PATCH', body: { arbeitshinweise: trimmed || null } });
        onSaved?.(res.job);
      } catch (err) { console.warn('[arbeitshinweise-save]', err.message); }
      setSaving(false);
    }, 700);
  }

  if (!editing && !value.trim()) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        style={{
          background: 'transparent', border: '1px dashed #d4d4d0',
          padding: '6px 12px', borderRadius: 6, color: '#5a5955',
          fontSize: 12, cursor: 'pointer',
        }}
      >+ Arbeitshinweis hinzufügen</button>
    );
  }

  if (!editing && value.trim()) {
    return (
      <div
        onClick={() => setEditing(true)}
        style={{
          background: '#fef3c7', border: '1px solid #fbbf24',
          padding: '10px 14px', borderRadius: 8, color: '#78350f',
          fontSize: 14, fontWeight: 500, cursor: 'text',
          display: 'flex', gap: 8, alignItems: 'center',
        }}
        title="Klicken zum Bearbeiten"
      >
        <span aria-hidden>⚠️</span>
        <span style={{ flex: 1, whiteSpace: 'pre-wrap' }}>{value}</span>
      </div>
    );
  }

  return (
    <div style={{ background: '#fef3c7', border: '1px solid #fbbf24', padding: 10, borderRadius: 8 }}>
      <textarea
        autoFocus rows={2}
        value={value}
        placeholder='z. B. "Keine KI-Bilder gewünscht — nur echte Fotos verwenden"'
        onChange={e => scheduleSave(e.target.value)}
        onBlur={() => setEditing(false)}
        style={{
          width: '100%', border: 'none', background: 'transparent',
          fontSize: 14, fontFamily: 'inherit', resize: 'vertical',
          color: '#78350f', outline: 'none',
        }}
      />
      <div style={{ fontSize: 11, color: '#92400e', marginTop: 4 }}>
        {saving ? 'Speichere…' : 'Auto-Save nach 0.7s'}
      </div>
    </div>
  );
}

export default function JobView() {
  const { kundeId, jobId } = useParams();
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  // Alte Bewerber-Verlinkung (?tab=bewerber) → neuer Bewerber-Tab. ?bewerbung bleibt
  // erhalten, damit der Bewerber-Tab die passende Akte direkt öffnen kann.
  useEffect(() => {
    if (sp.get('tab') !== 'bewerber') return;
    const bew = sp.get('bewerbung');
    navigate(`/kunden/${kundeId}/jobs/${jobId}/bewerber${bew ? `?bewerbung=${bew}` : ''}`, { replace: true });
  }, [sp, kundeId, jobId, navigate]);
  const { me, user, flags, isAdmin } = useAuth();
  // Creative-Wizard V2 (Test): Reiter per Flag. Alt-Reiter „Creatives" wird bei
  // hide_creatives_v1 ausgeblendet (nicht gelöscht — Rückweg bleibt jederzeit).
  // Reel-Modul (Test): Reiter nach Creatives V2, nur für Admins.
  const sichtbareTabs = TABS.flatMap(t => {
    if (t.to !== 'creatives') return [t];
    const alt = flags?.hide_creatives_v1 ? [] : [t];
    const v2 = flags?.creative_wizard_v2 ? [{ to: 'creatives-v2', label: 'Creatives V2 (Test)' }] : [];
    const reel = isAdmin ? [{ to: 'reel', label: 'Reel (Test)' }] : [];
    return [...alt, ...v2, ...reel];
  });
  const [job, setJob] = useState(null);
  const [kunde, setKunde] = useState(null);
  const [projekt, setProjekt] = useState(null);
  const [laufzeit, setLaufzeit] = useState(null);     // laufzeitStatus aus GET /jobs/:id
  const [geteiltMit, setGeteiltMit] = useState([]);   // andere Stellen am selben Projekt
  const [meta, setMeta] = useState(null); // Meta-Kennzahlen aus GET /jobs/:id
  const [team, setTeam] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tabStatus, setTabStatus] = useState(null); // { auto, manual, effective }
  const [letzteAktivitaet, setLetzteAktivitaet] = useState(null); // jüngstes Aktivitäts-Event (tab-übergreifend)
  const [fotoWarten, setFotoWarten] = useState(null); // { fehlt_fotos, fehlt_logo, angefragt_am, ueberfaellig } | null
  const [fotoReminderBusy, setFotoReminderBusy] = useState(false);

  const loadTabStatus = useCallback(
    () => api(`/jobs/${jobId}/tab-status`).then(setTabStatus).catch(() => {}),
    [jobId],
  );
  useEffect(() => { loadTabStatus(); }, [loadTabStatus]);

  async function toggleTab(tab) {
    if (!tabStatus) return;
    const next = !tabStatus.effective[tab];
    const manual = { ...tabStatus.manual, [tab]: next };
    setTabStatus(ts => ({ ...ts, manual, effective: { ...ts.effective, [tab]: next } })); // optimistisch
    try {
      await api(`/jobs/${jobId}`, { method: 'PATCH', body: { tab_status: manual } });
    } catch (e) { /* ignore */ }
    loadTabStatus();
  }

  // Tracking von Hintergrund-Tasks (übersteht Tab-Wechsel innerhalb des Jobs)
  const [pendingCreatives, setPendingCreatives] = useState(0);    // # erwartete neue Bilder
  const [pendingReels, setPendingReels] = useState([]);            // [parent_creative_id, …]
  const creativesBaselineRef = useRef(null);                       // # Creatives als wir den Job geladen haben

  // Lädt sowohl Job als auch Kunden neu — z.B. nach Logo-Upload, damit kunde.logo_url aktuell ist.
  function reload() {
    loadTabStatus(); // Auto-Erkennung aktualisieren (Creatives/Funnel/Export können sich geändert haben)
    return Promise.all([
      api(`/jobs/${jobId}`).then(r => { setJob(r.job); setMeta(r.meta || null); if (r.projekt) setProjekt(r.projekt); setLaufzeit(r.laufzeit || null); setGeteiltMit(r.geteilt_mit || []); }),
      api(`/kunden/${kundeId}`).then(r => setKunde(r.kunde)),
    ]);
  }

  // Werden vom JobCreatives aufgerufen wenn ein Background-Task startet.
  const startCreatives = useCallback(async (n) => {
    if (!n || n < 1) return;
    // Baseline: aktuelle Galerie-Größe (für sauberes Decrement)
    if (creativesBaselineRef.current === null) {
      try {
        const res = await api(`/creatives?job_id=${jobId}`);
        creativesBaselineRef.current = (res.creatives || []).length;
      } catch { creativesBaselineRef.current = 0; }
    }
    setPendingCreatives(p => p + n);
  }, [jobId]);

  const startReel = useCallback((parentCreativeId) => {
    if (!parentCreativeId) return;
    setPendingReels(prev => prev.includes(parentCreativeId) ? prev : [...prev, parentCreativeId]);
  }, []);

  // Polling — läuft NUR wenn etwas pending ist. Pollt /creatives, decrement entsprechend.
  useEffect(() => {
    if (pendingCreatives === 0 && pendingReels.length === 0) return;
    const startedAt = Date.now();
    const TIMEOUT_MS = 6 * 60 * 1000;
    const interval = setInterval(async () => {
      try {
        const res = await api(`/creatives?job_id=${jobId}`);
        const list = res.creatives || [];

        // Bilder
        if (pendingCreatives > 0 && creativesBaselineRef.current !== null) {
          const delta = list.length - creativesBaselineRef.current;
          if (delta > 0) {
            setPendingCreatives(prev => Math.max(0, prev - delta));
            creativesBaselineRef.current = list.length;
          }
        }

        // Reels
        if (pendingReels.length > 0) {
          const fertige = list.filter(c => c.typ === 'video' && pendingReels.includes(c.parent_id));
          if (fertige.length > 0) {
            const fertigIds = new Set(fertige.map(c => c.parent_id));
            setPendingReels(prev => prev.filter(id => !fertigIds.has(id)));
          }
        }

        // Sicherheits-Timeout
        if (Date.now() - startedAt > TIMEOUT_MS) {
          setPendingCreatives(0);
          setPendingReels([]);
        }
      } catch (err) { console.warn('[jobview-poll]', err.message); }
    }, 5000);
    return () => clearInterval(interval);
  }, [pendingCreatives, pendingReels, jobId]);

  // Beim Job-Wechsel: state resetten
  useEffect(() => {
    setPendingCreatives(0);
    setPendingReels([]);
    creativesBaselineRef.current = null;
  }, [jobId]);

  useEffect(() => {
    setLoading(true);
    Promise.all([api(`/jobs/${jobId}`), api(`/kunden/${kundeId}`)])
      .then(([j, k]) => {
        setJob(j.job);
        setKunde(k.kunde);
        setMeta(j.meta || null);
        // Präzise Verknüpfung: das vom Backend mitgelieferte Projekt (projekt_id-FK).
        // Ist es null, greift unten die kunde-basierte Fallback-Heuristik.
        setProjekt(j.projekt || null);
        setLaufzeit(j.laufzeit || null);
        setGeteiltMit(j.geteilt_mit || []);
      })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, [jobId, kundeId]);

  // Team (für @-Erwähnungen in Projekt-Kommentaren) — best-effort.
  useEffect(() => {
    api('/projekte/team').then(r => setTeam(r.team || [])).catch(() => setTeam([]));
  }, []);

  // Fallback: nur wenn KEIN Projekt präzise verknüpft ist (projekt_id null) —
  // dann die bisherige kunde-basierte Heuristik (erstes/primäres Projekt des Kunden).
  useEffect(() => {
    if (!job) return;
    if (job.projekt_id) return; // präzises Projekt kam bereits aus dem Job-Load
    if (!kundeId) { setProjekt(null); return; }
    api(`/projekte?kunde_id=${kundeId}`).then(r => {
      setProjekt((r.projekte || [])[0] || null);
    }).catch(() => setProjekt(null));
  }, [job?.id, job?.projekt_id, kundeId]);

  // Autor-Vorbelegung für Kommentare — gleiche Quelle wie Auth-Kontext (useAuth).
  // Wenn die E-Mail einem Team-Mitglied entspricht, dessen Name; sonst die E-Mail.
  const defaultAutor = useMemo(() => {
    const email = (me?.email || user?.email || '').toLowerCase();
    const match = team.find(t => (t.email || '').toLowerCase() === email);
    return match?.name || me?.email || user?.email || '';
  }, [me, user, team]);

  // Projekt manuell (um-)verknüpfen: PATCH /jobs/:id { projekt_id } → Job+Projekt neu laden.
  async function relinkProjekt(projektId) {
    await api(`/jobs/${jobId}`, { method: 'PATCH', body: { projekt_id: projektId || null } });
    const res = await api(`/jobs/${jobId}`);
    setJob(res.job);
    setProjekt(res.projekt || null);
  }

  // Jüngste Aktivität (tab-übergreifende "Zuletzt"-Zeile). Gleiche Quelle wie die
  // Timeline im Export-Tab — events[0] ist das neueste Event.
  useEffect(() => {
    if (!jobId) return;
    api(`/jobs/${jobId}/aktivitaet`)
      .then(r => setLetzteAktivitaet((r.events || [])[0] || null))
      .catch(() => setLetzteAktivitaet(null));
  }, [jobId, job?.id]);

  // Warten auf Fotos/Logo (gemeinsame Quelle mit "Nächster Schritt").
  const loadFotoWarten = useCallback(() => {
    if (!jobId) return;
    api(`/jobs/${jobId}/foto-status`)
      .then(r => setFotoWarten(r.warten || null))
      .catch(() => setFotoWarten(null));
  }, [jobId]);
  useEffect(() => { loadFotoWarten(); }, [loadFotoWarten, job?.id]);

  async function fotoErinnern() {
    if (!kundeId) return;
    setFotoReminderBusy(true);
    try {
      await api(`/kunden/${kundeId}/anfrage`, { method: 'POST', body: { reminder: true } });
      loadFotoWarten();
    } catch (err) { alert(`Erinnern fehlgeschlagen: ${err.message}`); }
    finally { setFotoReminderBusy(false); }
  }

  if (loading) return <div className="card empty">Lade…</div>;
  if (error) return <div className="alert alert-error">{error}</div>;
  if (!job) return <div className="card empty"><h2>Projekt nicht gefunden</h2></div>;

  const hasPending = pendingCreatives > 0 || pendingReels.length > 0;

  return (
    <JobContext.Provider value={{ job, kunde, projekt, laufzeit, geteiltMit, setProjekt, reload, startCreatives, startReel, pendingCreatives, pendingReels }}>
      <PageContainer wide />
      <div className="breadcrumb">
        <Link to="/kunden">Kunden</Link>
        <span aria-hidden>›</span>
        <Link to={`/kunden/${kundeId}`}>{kunde?.firmenname || 'Kunde'}</Link>
        <span aria-hidden>›</span>
        <span>{job.stelle || 'Projekt'}</span>
        {job?.anonym?.aktiv && (
          <span title={`Diese Stelle läuft anonym als „${job.anonym?.name || ''}" — Bewerber sehen nicht ${kunde?.firmenname || 'den Kunden'}.`}
            style={{ marginLeft: 8, fontSize: 12, fontWeight: 600, color: '#7c3aed',
              background: '#f3e8ff', border: '1px solid #e9d5ff', borderRadius: 999, padding: '2px 10px' }}>
            🕵️ anonym · als {job.anonym?.name || '—'}
          </span>
        )}
      </div>

      {/* Formular-Ausgefüllt-Hinweis — dezenter grüner Info-Banner wenn der
          Kunde den Job über das öffentliche Formular submitted hat. Zeitpunkt
          ist job.created_at (Insert erfolgt exakt beim submit). */}
      {job.eingabe_methode === 'formular' && (
        <div style={{
          display: 'flex', gap: 8, alignItems: 'center',
          background: '#dcfce7', border: '1px solid #86efac',
          padding: '8px 14px', borderRadius: 8, marginBottom: 10,
          fontSize: 13, color: '#166534',
        }}>
          <span aria-hidden style={{ fontSize: 16 }}>✅</span>
          <span>
            <strong>Vom Kunden ausgefüllt</strong> am{' '}
            {new Date(job.created_at).toLocaleString('de-DE', {
              day: '2-digit', month: '2-digit', year: 'numeric',
              hour: '2-digit', minute: '2-digit',
            })} Uhr
            {kunde?.ansprechpartner ? ` · ${kunde.ansprechpartner}` : ''}
          </span>
        </div>
      )}

      {/* Stellen-Layout: schmale Bereichs-Sidebar links (Kopf + Navigation),
          Inhalt rechts in voller Restbreite. Unter ~1100px klappt die Sidebar
          zu einer Icon-Leiste mit Tooltips (CSS). */}
      <div className="job-layout">
        <aside className="job-nav">
          <div className="job-nav-head">
            <div className="job-nav-title" title={job.stelle || 'Unbenanntes Projekt'}>{job.stelle || 'Unbenanntes Projekt'}</div>
            {(job.region || job.gehalt) && (
              <div className="job-nav-sub">{[job.region, job.gehalt].filter(Boolean).join(' · ')}</div>
            )}
            {projekt ? (
              <div className="job-nav-badges">
                <Link to="vertrag" style={{ textDecoration: 'none' }} title="Zu Vertrag & Status">
                  <StatusBadge projekt={projekt} laufzeit={laufzeit} />
                </Link>
                <VertragsartPill projekt={projekt} />
                {projekt.werbebudget_modus === 'empfehlung' && (
                  <span title="Werbebudget nicht über TalentOne abgerechnet — Kunden-Zahlungsmittel im Werbekonto hinterlegen (kein Zahlungslink)."
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#f0f9ff', color: '#075985', border: '1px solid #bae6fd', padding: '4px 10px', borderRadius: 100, fontSize: 12, fontWeight: 600 }}>
                    💰 Budget: {projekt.tagesbudget_empfehlung ? `${projekt.tagesbudget_empfehlung} €/Tag, ` : ''}Kunde zahlt direkt
                  </span>
                )}
                <ProjektGarantieInline projekt={projekt} fortschritt={job.garantie_fortschritt} />
              </div>
            ) : (
              <div className="job-nav-badges"><UebertragenButton jobId={jobId} onCreated={setProjekt} /></div>
            )}
            <LiegenPause job={job} onChange={setJob} />
          </div>
          <nav className="job-nav-list">
            {sichtbareTabs.map(t => {
              const done = tabStatus?.effective?.[t.to] === true;
              const manuell = typeof tabStatus?.manual?.[t.to] === 'boolean';
              const neu = t.to === 'bewerber' ? (tabStatus?.bewerber_neu || 0) : 0;
              return (
                <NavLink key={t.to} to={t.to} title={t.label}
                  className={({ isActive }) => `job-nav-item ${isActive ? 'is-active' : ''}`}>
                  <span className="job-nav-ico" aria-hidden>{JOB_NAV_ICON[t.to] || '•'}</span>
                  <span className="job-nav-label">{t.label}</span>
                  {neu > 0 && <span className="job-nav-neu" title={`${neu} neue Bewerber`}>{neu}</span>}
                  {tabStatus && (
                    <span
                      role="button"
                      tabIndex={0}
                      className={`job-nav-dot ${done ? 'is-done' : ''} ${manuell ? 'is-manual' : ''}`}
                      title={done
                        ? `Erledigt${manuell ? ' (manuell)' : ' (automatisch erkannt)'} — Klick zum Zurücksetzen`
                        : 'Als erledigt markieren'}
                      onClick={e => { e.preventDefault(); e.stopPropagation(); toggleTab(t.to); }}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggleTab(t.to); } }}
                    >{done ? '✓' : '○'}</span>
                  )}
                </NavLink>
              );
            })}
          </nav>
        </aside>

        <div className="job-main">
          {/* Arbeitshinweis — tab-übergreifend */}
          <ArbeitshinweiseInline job={job} onSaved={(updated) => setJob(updated)} />

      {/* Operative Leiste: Werbekosten-Badge + Monatsbudget (Vertrag/Status → eigener Tab) */}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <WerbekostenBadge projekt={projekt} onSaved={setProjekt} />
        <StellenLaufBadges jobId={job.id} />
        {projekt && <MonatsbudgetInput projekt={projekt} meta={meta} onSaved={reload} />}
      </div>

      {/* Meta-Kennzahlen kompakt */}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <MetaChips meta={meta} />
      </div>

      {/* Projekt-Kommentare (einklappbar) */}
      <ProjektKommentare projekt={projekt} team={team} defaultAutor={defaultAutor} />

      {/* Zuletzt passiert — jüngste Aktivität am Projekt, sichtbar auf jedem Tab */}
      {letzteAktivitaet && (
        <div style={{
          display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap',
          marginBottom: 12, padding: '6px 12px', borderRadius: 8,
          background: 'var(--gray-50, #f7f7f5)', border: '1px solid var(--line, #eee)',
          fontSize: 12.5, color: 'var(--ink-3, #666)',
        }}>
          <span aria-hidden>{letzteAktivitaet.icon || '🕑'}</span>
          <span><strong style={{ color: 'var(--ink, #333)' }}>Zuletzt:</strong> {letzteAktivitaet.titel}</span>
          {letzteAktivitaet.at && (
            <span style={{ color: 'var(--ink-4, #999)' }}>
              · {new Date(letzteAktivitaet.at).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}
            </span>
          )}
        </div>
      )}

      {/* Warten auf Fotos/Logo — tab-übergreifend im Status-Block */}
      {fotoWarten && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          marginBottom: 12, padding: '8px 14px', borderRadius: 8,
          background: fotoWarten.ueberfaellig ? '#fffbeb' : '#eff6ff',
          border: `1px solid ${fotoWarten.ueberfaellig ? '#fde68a' : '#bfdbfe'}`,
          borderLeft: `4px solid ${fotoWarten.ueberfaellig ? '#f59e0b' : '#3b82f6'}`,
          fontSize: 13, color: fotoWarten.ueberfaellig ? '#92400e' : '#1e40af',
        }}>
          <span aria-hidden>{fotoWarten.ueberfaellig ? '⚠️' : '📸'}</span>
          <span style={{ flex: 1, minWidth: 200 }}>
            <strong>Warten auf {[fotoWarten.fehlt_fotos && 'Fotos', fotoWarten.fehlt_logo && 'Logo'].filter(Boolean).join(' & ')}</strong>
            {fotoWarten.angefragt_am && ` (angefragt am ${new Date(fotoWarten.angefragt_am).toLocaleDateString('de-DE')}${fotoWarten.tage != null ? `, ${fotoWarten.tage} Tage` : ''})`}
          </span>
          {fotoWarten.ueberfaellig && (
            <button type="button" className="btn-ghost btn-sm" onClick={fotoErinnern} disabled={fotoReminderBusy}
              title="Die bestehende Anfrage-Mail erneut senden">
              {fotoReminderBusy ? 'Sende…' : '🔔 Erinnern'}
            </button>
          )}
        </div>
      )}

      {hasPending && (
        <div className="bg-task-banner">
          <span className="bg-task-spinner" aria-hidden />
          <span className="bg-task-msgs">
            {pendingCreatives > 0 && (
              <span>⏳ {pendingCreatives} Creative{pendingCreatives === 1 ? '' : 's'} wird/werden generiert…</span>
            )}
            {pendingReels.length > 0 && (
              <span>🎬 {pendingReels.length} Reel{pendingReels.length === 1 ? '' : 's'} wird erstellt…</span>
            )}
          </span>
          <span className="bg-task-hint">Du kannst weiter arbeiten — fertige Ergebnisse erscheinen automatisch im Creatives-Tab.</span>
        </div>
      )}

          <div className="tab-content">
            <Outlet />
          </div>
        </div>
      </div>
    </JobContext.Provider>
  );
}

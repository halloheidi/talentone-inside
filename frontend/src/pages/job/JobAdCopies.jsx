import { useEffect, useRef, useState } from 'react';
import { useJob } from '../JobView.jsx';
import { api } from '../../lib/api.js';
import { getBrandBaseUrl } from '../../lib/branding.js';

const STYLES = [
  { id: 'emotional', label: 'Emotional',     subtitle: 'Story / Gefühl', words: '150–200 Wörter' },
  { id: 'benefit',   label: 'Benefits',      subtitle: 'Faktenbasiert',  words: '120–150 Wörter' },
  { id: 'kompakt',   label: 'Knackig',       subtitle: 'Social-Media-Hook', words: '50–80 Wörter' },
];

export default function JobAdCopies() {
  const { job } = useJob();
  // Neukundengewinnung: manuelle Copy-Verwaltung statt der KI-Oberfläche.
  return (
    <>
      {job.projekttyp === 'neukundengewinnung' ? <ManualAdCopies /> : <RecruitingAdCopies />}
      <SprachvarianteAdCopies />
    </>
  );
}

/* ══════════════════════ Sprachvariante (PL) ══════════════════════
   Übersetzte Ad-Copies als eigene Variante (sprache + original_id). DE bleibt
   unberührt; PL ist editierbar (Auto-Save beim Verlassen) und im Export/PDF
   mit Sprach-Label enthalten. Entwurf — nichts wird hochgeladen. */
const SPRACH_OPTIONEN = [{ code: 'pl', label: 'Polnisch' }];
const STIL_LABEL = Object.fromEntries(STYLES.map(s => [s.id, s.label]));

function SprachvarianteAdCopies() {
  const { job } = useJob();
  const [sprache, setSprache] = useState('pl');
  const [items, setItems] = useState([]);
  const [deItems, setDeItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [savingId, setSavingId] = useState(null);
  const [error, setError] = useState('');

  function load() {
    Promise.all([api(`/adcopies?job_id=${job.id}&sprache=${sprache}`), api(`/adcopies?job_id=${job.id}`)])
      .then(([pl, de]) => { setItems(pl.adcopies || []); setDeItems(de.adcopies || []); })
      .catch(e => setError(e.message));
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [job.id, sprache]);

  async function uebersetzen(force = false) {
    setBusy(true); setError('');
    try {
      const res = await api('/adcopies/uebersetzen', { method: 'POST', body: { job_id: job.id, sprache, force } });
      if (res.errors?.length) setError(`${res.errors.length} Übersetzung(en) fehlgeschlagen: ${res.errors[0].error}`);
      else if (res.skipped?.length && !force) setError(`${res.skipped.length} manuell bearbeitete Übersetzung(en) nicht überschrieben.`);
      load();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function speichern(item, patch) {
    setSavingId(item.id);
    try {
      const res = await api(`/adcopies/${item.id}`, { method: 'PATCH', body: { text: patch.text ?? item.text, ueberschriften: patch.ueberschriften ?? item.ueberschriften } });
      setItems(prev => prev.map(i => i.id === item.id ? res.adcopy : i));
    } catch (e) { setError(e.message); }
    finally { setSavingId(null); }
  }

  if (!deItems.length && !items.length) return null;
  const sprachLabel = SPRACH_OPTIONEN.find(o => o.code === sprache)?.label || sprache;

  return (
    <section style={{ marginTop: 32 }}>
      <div className="adcopy-head">
        <div>
          <h2 className="section-title">🌐 Sprachvariante · {sprachLabel}</h2>
          <p className="section-sub">Übersetzte Ad-Copies (Entwurf). Deutsch bleibt unverändert; Funnel-Link ist noch der deutsche.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select value={sprache} onChange={e => setSprache(e.target.value)}
            style={{ fontSize: 12, padding: '4px 6px', border: '1px solid var(--line, #ececea)', borderRadius: 6, background: '#fff' }}>
            {SPRACH_OPTIONEN.map(o => <option key={o.code} value={o.code}>{o.label}</option>)}
          </select>
          <button className="btn-primary btn-sm" disabled={busy || !deItems.length}
            onClick={() => {
              const bearbeitet = items.some(i => i.bearbeitet);
              uebersetzen(bearbeitet && confirm('Manuell bearbeitete Übersetzungen ebenfalls neu übersetzen (überschreibt Änderungen)?'));
            }}>
            {busy ? 'Übersetze…' : items.length ? `Neu übersetzen nach ${sprachLabel}` : `Übersetzen nach ${sprachLabel}`}
          </button>
        </div>
      </div>
      {error && <div className="alert alert-error" style={{ marginBottom: 12 }}>{error}</div>}
      {items.length > 0 && (
        <div className="adcopy-grid">
          {items.map(item => {
            const de = deItems.find(d => d.id === item.original_id);
            return (
              <div key={item.id} className={`adcopy-card ${item.bearbeitet ? 'is-edited' : ''}`}>
                <header className="adcopy-card-head">
                  <div>
                    <div className="adcopy-style">{STIL_LABEL[item.stil] || item.stil || 'Copy'} · {sprache.toUpperCase()}</div>
                    <div className="adcopy-substyle">{de ? 'Übersetzung der deutschen Fassung' : 'Original gelöscht'}</div>
                  </div>
                  {item.bearbeitet && <span className="adcopy-edited-badge">bearbeitet</span>}
                </header>
                <textarea className="adcopy-text" defaultValue={item.text} key={`${item.id}-${item.text?.length}`}
                  onBlur={e => { if (e.target.value !== item.text) speichern(item, { text: e.target.value }); }} />
                {(item.ueberschriften || []).length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 0' }}>
                    {(item.ueberschriften || []).map((u, idx) => (
                      <label key={idx} style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                        {idx === 0 ? 'Headline' : idx === 1 && item.ueberschriften.length === 2 ? 'Beschreibung' : `Überschrift ${idx + 1}`}
                        {de?.ueberschriften?.[idx] && <span style={{ color: 'var(--ink-4)' }}> · DE: {de.ueberschriften[idx]}</span>}
                        <input type="text" defaultValue={u} key={`${item.id}-u${idx}-${u}`}
                          style={{ width: '100%', fontSize: 13, padding: '4px 6px', border: '1px solid var(--line, #ececea)', borderRadius: 6 }}
                          onBlur={e => {
                            if (e.target.value === u) return;
                            const neu = [...item.ueberschriften]; neu[idx] = e.target.value;
                            speichern(item, { ueberschriften: neu });
                          }} />
                      </label>
                    ))}
                  </div>
                )}
                <footer className="adcopy-card-foot">
                  <span style={{ fontSize: 12, fontWeight: 600, color: savingId === item.id ? 'var(--ink-3)' : '#0a8043' }}>
                    {savingId === item.id ? 'Speichert…' : '✓ Gespeichert'}
                  </span>
                </footer>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function RecruitingAdCopies() {
  const { job, kunde } = useJob();
  const [items, setItems] = useState([]);                  // alle adcopies aus DB
  const [drafts, setDrafts] = useState({});                // { stil: text } — User-Edit
  const [savingId, setSavingId] = useState(null);
  const [regenStil, setRegenStil] = useState(null);        // welcher Style gerade neu generiert wird
  const [genAllBusy, setGenAllBusy] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(null);
  const [copiedUeb, setCopiedUeb] = useState(null);
  const [funnelUrl, setFunnelUrl] = useState(null);
  const [updateLinksBusy, setUpdateLinksBusy] = useState(false);

  function load() {
    setLoading(true);
    Promise.all([
      api(`/adcopies?job_id=${job.id}`),
      api(`/funnels?job_id=${job.id}`).catch(() => ({ funnel: null })),
    ])
      .then(([res, f]) => {
        const list = res.adcopies || [];
        setItems(list);
        setDrafts(Object.fromEntries(list.map(c => [c.stil, c.text])));
        // Funnel-URL ermitteln (gleiche Logik wie Backend)
        const fn = f.funnel;
        if (fn?.extern && fn.extern_url) setFunnelUrl(fn.extern_url);
        else if (fn?.veroeffentlicht) setFunnelUrl(`${getBrandBaseUrl(kunde?.agentur)}/f/${fn.id}`);
        else setFunnelUrl(null);
      })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [job.id]);

  /* ───── Kunden-Kommentare aus Review laden ───── */
  const [reviewKommentare, setReviewKommentare] = useState({});
  useEffect(() => {
    let cancelled = false;
    api(`/jobs/${job.id}/export/review`)
      .then(res => {
        if (cancelled) return;
        const k = res.review?.kommentare;
        setReviewKommentare(k && typeof k === 'object' ? k : {});
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [job.id]);

  /* ───── Headlines / Überschriften ───── */
  const [headlines, setHeadlines] = useState([]);
  const [headlinesBusy, setHeadlinesBusy] = useState(false);
  const [headlinesCopiedIdx, setHeadlinesCopiedIdx] = useState(null);
  const [headlinesDirty, setHeadlinesDirty] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api(`/adcopies/headlines?job_id=${job.id}`)
      .then(res => { if (!cancelled) setHeadlines(res.headlines || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [job.id]);

  async function generateHeadlines() {
    setHeadlinesBusy(true);
    try {
      const res = await api('/adcopies/headlines/generate', { method: 'POST', body: { job_id: job.id } });
      setHeadlines(res.headlines || []);
      setHeadlinesDirty(false);
    } catch (err) {
      alert(`Headlines: ${err.message}`);
    } finally {
      setHeadlinesBusy(false);
    }
  }

  const headlinesTimer = useRef(null);
  async function saveHeadlinesNow(arr) {
    try {
      await api('/adcopies/headlines', { method: 'PATCH', body: { job_id: job.id, headlines: arr } });
      setHeadlinesDirty(false);
    } catch { /* dirty bleibt — nächster Blur/Tastendruck versucht erneut */ }
  }
  function saveHeadlines() { return saveHeadlinesNow(headlines); }

  function setHeadlineAt(idx, val) {
    setHeadlines(prev => {
      const next = prev.map((h, i) => i === idx ? val : h);
      clearTimeout(headlinesTimer.current);
      headlinesTimer.current = setTimeout(() => saveHeadlinesNow(next), 800);
      return next;
    });
    setHeadlinesDirty(true);
  }

  async function copyHeadline(idx) {
    try {
      await navigator.clipboard.writeText(headlines[idx] || '');
      setHeadlinesCopiedIdx(idx);
      setTimeout(() => setHeadlinesCopiedIdx(null), 1200);
    } catch (e) {}
  }

  async function updateLinks() {
    setUpdateLinksBusy(true);
    try {
      const res = await api('/adcopies/update-links', { method: 'POST', body: { job_id: job.id } });
      load(); // reload mit aktualisierten Texten
      alert(`${res.updated} Text(e) aktualisiert${res.skipped ? `, ${res.skipped} unverändert` : ''}.`);
    } catch (err) {
      alert(err.message);
    } finally {
      setUpdateLinksBusy(false);
    }
  }

  function findItem(stil) { return items.find(c => c.stil === stil); }
  function isDirty(stil) {
    const cur = findItem(stil);
    if (!cur) return false;
    return (drafts[stil] ?? '') !== cur.text;
  }

  async function generateAll() {
    setError('');
    const hatBearbeitet = items.some(c => c.bearbeitet);
    const force = hatBearbeitet
      ? confirm('Achtung: mindestens ein Text wurde manuell bearbeitet. Wirklich alle drei überschreiben?')
      : false;
    if (hatBearbeitet && !force) return;
    setGenAllBusy(true);
    try {
      const res = await api('/adcopies/generate', {
        method: 'POST',
        body: { job_id: job.id, force: !!force },
      });
      // Liste neu laden für sauberes Mergen mit Skipped/Errors
      load();
      if (res.errors?.length) setError(`Teilfehler: ${res.errors.map(e => `${e.stil}: ${e.error}`).join(' · ')}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setGenAllBusy(false);
    }
  }

  async function generateOne(stil) {
    const existing = findItem(stil);
    if (existing?.bearbeitet) {
      const ok = confirm(`Der Text "${stil}" wurde manuell bearbeitet. Wirklich überschreiben?`);
      if (!ok) return;
    }
    setError('');
    setRegenStil(stil);
    try {
      let next;
      if (existing) {
        const res = await api(`/adcopies/${existing.id}/regenerate`, { method: 'POST' });
        next = res.adcopy;
      } else {
        const res = await api('/adcopies/generate', {
          method: 'POST',
          body: { job_id: job.id, styles: [stil], force: true },
        });
        next = res.adcopies?.[0];
      }
      if (next) {
        setItems(prev => [...prev.filter(c => c.id !== next.id && c.stil !== next.stil), next]);
        setDrafts(prev => ({ ...prev, [next.stil]: next.text }));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setRegenStil(null);
    }
  }

  const saveTimers = useRef({});
  // Debounced Auto-Save pro Stil. textOverride, damit der jüngste Tastendruck
  // gespeichert wird (drafts-State ist im setTimeout ggf. noch nicht aktualisiert).
  async function saveOne(stil, textOverride) {
    const existing = findItem(stil);
    if (!existing) return;
    const text = textOverride !== undefined ? textOverride : (drafts[stil] ?? '');
    setSavingId(existing.id);
    try {
      const res = await api(`/adcopies/${existing.id}`, {
        method: 'PATCH',
        body: { text },
      });
      setItems(prev => prev.map(c => c.id === existing.id ? res.adcopy : c));
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingId(null);
    }
  }
  function scheduleSave(stil, val) {
    clearTimeout(saveTimers.current[stil]);
    saveTimers.current[stil] = setTimeout(() => saveOne(stil, val), 800);
  }

  async function copyOne(stil) {
    try {
      await navigator.clipboard.writeText(drafts[stil] ?? '');
      setCopied(stil);
      setTimeout(() => setCopied(null), 1500);
    } catch (err) {
      alert('Kopieren fehlgeschlagen.');
    }
  }

  // Einzelne Meta-Überschrift kopieren (key = `${adcopyId}:${idx}`).
  async function copyUeberschrift(key, text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedUeb(key);
      setTimeout(() => setCopiedUeb(null), 1500);
    } catch (err) {
      alert('Kopieren fehlgeschlagen.');
    }
  }

  const hasItems = items.length > 0;
  const hasPlaceholder = hasItems && items.some(i => (drafts[i.stil] || i.text || '').includes('[Funnel-Link wird ergänzt]'));
  const hasOldLink = hasItems && funnelUrl && items.some(i => {
    const t = drafts[i.stil] || i.text || '';
    return /https?:\/\/\S+/.test(t) && !t.includes(funnelUrl);
  });
  const canUpdateLinks = !!funnelUrl && hasItems && (hasPlaceholder || hasOldLink || items.some(i => {
    const t = drafts[i.stil] || i.text || '';
    return !t.includes(funnelUrl);
  }));

  return (
    <div>
      <div className="adcopy-head">
        <div>
          <h2 className="section-title">Werbetexte</h2>
          <p className="section-sub">Drei Stile auf Basis aller Briefing-Infos. Editierbar, einzeln oder alle neu generierbar.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {funnelUrl && canUpdateLinks && (
            <button className="btn-ghost" onClick={updateLinks} disabled={updateLinksBusy}>
              {updateLinksBusy ? 'Aktualisiere…' : '🔗 Links in Ad Copies aktualisieren'}
            </button>
          )}
          <button className="btn-primary" onClick={generateAll} disabled={genAllBusy || regenStil}>
            {genAllBusy ? 'Generiere alle…' : (items.length ? 'Alle neu generieren' : 'Ad Copies generieren')}
          </button>
        </div>
      </div>

      {!funnelUrl && (
        <div className="warn-banner">
          ⚠️ Noch kein Bewerbungslink vorhanden — bitte zuerst im Tab „Funnel" einen Funnel anlegen und veröffentlichen oder einen externen Link eintragen. Solange erscheint im Text nur ein Platzhalter.
        </div>
      )}

      {/* ─────── Headlines / Überschriften ─────── */}
      <section className="card-form" style={{ marginBottom: 18 }}>
        <div className="adcopy-head" style={{ marginBottom: 0 }}>
          <div>
            <div className="form-section-title" style={{ marginBottom: 4 }}>Überschriften (Headlines)</div>
            <div className="motiv-sub">
              5 kurze Headlines mit Emoji — für Meta-Anzeigen-Texte oder als Variante in den Funnel-Screens. Editierbar.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {headlines.length > 0 && (
              <span style={{ fontSize: 12, fontWeight: 600, color: headlinesDirty ? 'var(--ink-4)' : '#0a8043' }}>
                {headlinesDirty ? 'Auto-Save…' : '✓ Gespeichert'}
              </span>
            )}
            <button className="btn-ghost btn-sm" onClick={generateHeadlines} disabled={headlinesBusy}>
              {headlinesBusy ? 'Generiere…' : (headlines.length ? '🔄 Neu generieren' : '✨ Headlines generieren')}
            </button>
          </div>
        </div>

        {headlinesBusy && headlines.length === 0 && (
          <div className="motiv-skeleton" style={{ marginTop: 12 }}><div /><div /><div /><div /><div /></div>
        )}

        {headlines.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
            {headlines.map((h, i) => (
              <div key={i} className="headline-row">
                <span className="headline-num">{i + 1}</span>
                <input
                  type="text"
                  value={h}
                  onChange={e => setHeadlineAt(i, e.target.value)}
                  onBlur={() => headlinesDirty && saveHeadlines()}
                  maxLength={80}
                  className="headline-input"
                />
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => copyHeadline(i)}
                  title="In Zwischenablage kopieren"
                >{headlinesCopiedIdx === i ? '✓ Kopiert' : 'Kopieren'}</button>
              </div>
            ))}
            <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 4 }}>
              Tipp: Pro Headline max. 40 Zeichen für Meta-Anzeigen. Änderungen werden beim Verlassen des Felds automatisch gespeichert.
            </div>
          </div>
        )}

        {!headlinesBusy && headlines.length === 0 && (
          <p className="motiv-sub" style={{ marginTop: 12, marginBottom: 0 }}>
            Noch keine Headlines generiert — Klick oben rechts auf „Headlines generieren".
          </p>
        )}
      </section>

      {error && <div className="alert alert-error" style={{ marginBottom: 14 }}>{error}</div>}

      {loading ? (
        <div className="card empty">Lade…</div>
      ) : items.length === 0 && !genAllBusy ? (
        <div className="card empty">
          <h2>Noch keine Ad Copies</h2>
          <p>Klick auf „Ad Copies generieren". Dauert ~10–20 Sekunden für alle drei.</p>
        </div>
      ) : (
        <div className="adcopy-grid">
          {STYLES.map(s => {
            const item = findItem(s.id);
            const text = drafts[s.id] ?? '';
            const dirty = isDirty(s.id);
            const busy = regenStil === s.id || (genAllBusy && !item);
            return (
              <div key={s.id} className={`adcopy-card ${item?.bearbeitet ? 'is-edited' : ''}`}>
                <header className="adcopy-card-head">
                  <div>
                    <div className="adcopy-style">{s.label}</div>
                    <div className="adcopy-substyle">{s.subtitle} · {s.words}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {item?.bearbeitet && <span className="adcopy-edited-badge">bearbeitet</span>}
                    {item && (reviewKommentare[`adcopy_${item.id}`] || '').trim() && (
                      <span className="adcopy-feedback-badge" title="Kunde hat einen Änderungswunsch hinterlassen">📝 Änderungswunsch</span>
                    )}
                  </div>
                </header>

                {item && (reviewKommentare[`adcopy_${item.id}`] || '').trim() && (
                  <div className="creative-kommentar" style={{ margin: '8px 0 12px' }}>
                    <div className="creative-kommentar-head">📝 Änderungswunsch vom Kunden</div>
                    <div className="creative-kommentar-body">{reviewKommentare[`adcopy_${item.id}`]}</div>
                  </div>
                )}

                {!item && (genAllBusy || busy) && (
                  <div className="adcopy-skeleton">
                    <div /><div /><div /><div /><div className="short" />
                  </div>
                )}

                {item && (
                  <textarea
                    className="adcopy-text"
                    value={text}
                    onChange={e => { const v = e.target.value; setDrafts(prev => ({ ...prev, [s.id]: v })); scheduleSave(s.id, v); }}
                    onBlur={() => { clearTimeout(saveTimers.current[s.id]); if (isDirty(s.id)) saveOne(s.id, drafts[s.id]); }}
                    rows={s.id === 'kompakt' ? 6 : (s.id === 'benefit' ? 12 : 14)}
                    disabled={busy}
                  />
                )}

                {item && Array.isArray(item.ueberschriften) && item.ueberschriften.length > 0 && (
                  <div style={{ marginTop: 10, borderTop: '1px dashed var(--line, #e5e5e5)', paddingTop: 10 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.05, color: 'var(--ink-3)', marginBottom: 6 }}>
                      Überschriften · Meta (~40 Zeichen)
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {item.ueberschriften.map((u, i) => {
                        const key = `${item.id}:${i}`;
                        const tooLong = (u || '').length > 40;
                        return (
                          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ flex: 1, fontSize: 13 }} title={tooLong ? 'Länger als 40 Zeichen — wird bei Meta ggf. abgeschnitten' : undefined}>
                              {u}{tooLong && <span style={{ color: 'var(--ink-4, #b26b00)', marginLeft: 6, fontSize: 11 }}>· {u.length}</span>}
                            </span>
                            <button type="button" className="btn-ghost btn-sm" onClick={() => copyUeberschrift(key, u)} title="In Zwischenablage kopieren">
                              {copiedUeb === key ? '✓ Kopiert' : 'Kopieren'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {!item && !busy && (
                  <div className="adcopy-empty">
                    <button className="btn-ghost btn-sm" onClick={() => generateOne(s.id)}>Diesen Stil generieren</button>
                  </div>
                )}

                {item && (
                  <footer className="adcopy-card-foot">
                    <div className="adcopy-actions-left">
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() => copyOne(s.id)}
                        title="In Zwischenablage kopieren"
                      >
                        {copied === s.id ? '✓ Kopiert' : 'Kopieren'}
                      </button>
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() => generateOne(s.id)}
                        disabled={busy}
                      >
                        {busy ? 'Generiere…' : 'Neu generieren'}
                      </button>
                    </div>
                    <span style={{ fontSize: 12, fontWeight: 600, color: savingId === item.id ? 'var(--ink-3)' : (dirty ? 'var(--ink-4)' : '#0a8043') }}>
                      {savingId === item.id ? 'Speichert…' : (dirty ? 'Auto-Save…' : '✓ Gespeichert')}
                    </span>
                  </footer>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ══════════════════════ Manuelle Ad-Copies (Neukundengewinnung) ══════════════════════
   Meta-Positionslogik: ueberschriften[0] = Headline, ueberschriften[1] = Beschreibung. */
const LEER_FORM = { stil: '', text: '', headline: '', beschreibung: '' };

function ManualAdCopies() {
  const { job } = useJob();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState(LEER_FORM);
  const [creating, setCreating] = useState(false);
  const [editId, setEditId] = useState(null);
  const [editForm, setEditForm] = useState(LEER_FORM);
  const [saving, setSaving] = useState(false);

  function load() {
    setLoading(true);
    api(`/adcopies?job_id=${job.id}`)
      .then(res => setItems(res.adcopies || []))
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [job.id]);

  async function create(e) {
    e?.preventDefault();
    if (!form.stil.trim() && !form.text.trim()) {
      setError('Bitte mindestens eine Bezeichnung oder einen Primary Text angeben.');
      return;
    }
    setCreating(true);
    setError('');
    try {
      await api('/adcopies/manuell', {
        method: 'POST',
        body: {
          job_id: job.id,
          stil: form.stil.trim(),
          text: form.text,
          headline: form.headline,
          beschreibung: form.beschreibung,
        },
      });
      setForm(LEER_FORM);
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  function startEdit(a) {
    const u = a.ueberschriften || [];
    setEditId(a.id);
    setEditForm({ stil: a.stil || '', text: a.text || '', headline: u[0] || '', beschreibung: u[1] || '' });
  }
  function cancelEdit() { setEditId(null); setEditForm(LEER_FORM); }

  async function saveEdit(id) {
    setSaving(true);
    setError('');
    try {
      await api(`/adcopies/${id}`, {
        method: 'PATCH',
        body: {
          text: editForm.text,
          stil: editForm.stil.trim(),
          headline: editForm.headline,
          beschreibung: editForm.beschreibung,
        },
      });
      cancelEdit();
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function remove(id) {
    if (!confirm('Diese Ad-Copy wirklich löschen?')) return;
    try {
      await api(`/adcopies/${id}`, { method: 'DELETE' });
      setItems(prev => prev.filter(a => a.id !== id));
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div>
      <div className="adcopy-head">
        <div>
          <h2 className="section-title">Werbetexte</h2>
          <p className="section-sub">Ad-Copies manuell erfassen. Werden im Kundenportal als Paar zum zugeordneten Creative angezeigt.</p>
        </div>
      </div>

      {error && <div className="alert alert-error" style={{ marginBottom: 14 }}>{error}</div>}

      {/* ─────── Liste ─────── */}
      {loading ? (
        <div className="card empty">Lade…</div>
      ) : items.length === 0 ? (
        <div className="card empty">
          <h2>Noch keine Ad-Copies</h2>
          <p>Lege unten die erste Ad-Copy an.</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 12, marginBottom: 22 }}>
          {items.map(a => {
            const u = a.ueberschriften || [];
            const inEdit = editId === a.id;
            return (
              <div key={a.id} className="card-form">
                {inEdit ? (
                  <div style={{ display: 'grid', gap: 10 }}>
                    <label className="field field-full">
                      <span>Bezeichnung</span>
                      <input type="text" value={editForm.stil} onChange={e => setEditForm(f => ({ ...f, stil: e.target.value }))} />
                    </label>
                    <label className="field field-full">
                      <span>Primary Text</span>
                      <textarea rows={6} value={editForm.text} onChange={e => setEditForm(f => ({ ...f, text: e.target.value }))} />
                    </label>
                    <label className="field field-full">
                      <span>Headline</span>
                      <input type="text" value={editForm.headline} onChange={e => setEditForm(f => ({ ...f, headline: e.target.value }))} />
                    </label>
                    <label className="field field-full">
                      <span>Beschreibung</span>
                      <textarea rows={2} value={editForm.beschreibung} onChange={e => setEditForm(f => ({ ...f, beschreibung: e.target.value }))} />
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn-primary btn-sm" onClick={() => saveEdit(a.id)} disabled={saving}>
                        {saving ? 'Speichert…' : 'Speichern'}
                      </button>
                      <button className="btn-ghost btn-sm" onClick={cancelEdit} disabled={saving}>Abbrechen</button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
                      <div style={{ flex: 1, fontWeight: 700, fontSize: 15 }}>{a.stil || <em style={{ color: 'var(--ink-4)' }}>ohne Bezeichnung</em>}</div>
                      <button className="btn-ghost btn-sm" onClick={() => startEdit(a)}>Bearbeiten</button>
                      <button className="btn-ghost btn-sm btn-danger" onClick={() => remove(a.id)}>Löschen</button>
                    </div>
                    {a.text && (
                      <div style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.05, color: 'var(--ink-3)', marginBottom: 3 }}>Primary Text</div>
                        <div style={{ whiteSpace: 'pre-wrap', fontSize: 14 }}>{a.text}</div>
                      </div>
                    )}
                    {u[0] && (
                      <div style={{ marginBottom: 6 }}>
                        <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.05, color: 'var(--ink-3)', marginBottom: 3 }}>Headline</div>
                        <div style={{ fontSize: 14 }}>{u[0]}</div>
                      </div>
                    )}
                    {u[1] && (
                      <div>
                        <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.05, color: 'var(--ink-3)', marginBottom: 3 }}>Beschreibung</div>
                        <div style={{ fontSize: 14 }}>{u[1]}</div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ─────── Formular „Neue Ad-Copy" ─────── */}
      <form className="card-form" onSubmit={create}>
        <div className="form-section-title" style={{ marginBottom: 12 }}>Neue Ad-Copy</div>
        <div style={{ display: 'grid', gap: 10 }}>
          <label className="field field-full">
            <span>Bezeichnung</span>
            <input type="text" placeholder="z.B. A1 · Stromrechnung" value={form.stil} onChange={e => setForm(f => ({ ...f, stil: e.target.value }))} />
          </label>
          <label className="field field-full">
            <span>Primary Text</span>
            <textarea rows={6} placeholder="Haupttext der Anzeige…" value={form.text} onChange={e => setForm(f => ({ ...f, text: e.target.value }))} />
          </label>
          <label className="field field-full">
            <span>Headline</span>
            <input type="text" placeholder="Kurze Überschrift" value={form.headline} onChange={e => setForm(f => ({ ...f, headline: e.target.value }))} />
          </label>
          <label className="field field-full">
            <span>Beschreibung</span>
            <textarea rows={2} placeholder="Kurze Beschreibung unter der Headline" value={form.beschreibung} onChange={e => setForm(f => ({ ...f, beschreibung: e.target.value }))} />
          </label>
          <div>
            <button type="submit" className="btn-primary" disabled={creating}>
              {creating ? 'Speichert…' : 'Ad-Copy anlegen'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

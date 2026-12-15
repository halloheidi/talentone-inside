// Geteilte Bewerber-Liste + Kandidatenakte (Drawer).
import { anzeigeAntworten, hatUebersetzung, spracheVon, istFremdsprachig, sprachTooltip, SPRACH_LABEL } from '../lib/bewerbungSprache.js';
//
// EINE Komponente, zwei Modi:
//  - modus='kunde'  → Portal (Notizen ÜBER den Kandidaten sichtbar; Kundenfeedback + Kommentar editierbar)
//  - modus='intern' → /vorqualifizierung (B4): zusätzlich Kriterien-Checkliste + Ampel via onPatch editierbar
//
// Anzeige in BEIDEN Modi identisch; die Callbacks steuern nur die Editierbarkeit:
//  onPatch(patch)        → Notiz-/Kriterien-/Ampel-Edit (intern)
//  onFeedback(patch)     → Kundenfeedback (Status/VG) — im Portal immer vorhanden
//  onKommentar(text)     → neuer Kommentar in den gemeinsamen Verlauf (beide Modi)
//  onReload()            → Daten nach einer Mutation neu laden
import { useState, useEffect, useRef } from 'react';
import { t } from '../lib/anrede.js';
import { personenGruppen } from '../lib/dubletten.js';
import { openAnhang, anhangShareRequest } from '../lib/api.js';

/* ── Bewerber-Anhänge (Unterlagen): Dateityp-Badge + klickbarer Download ── */
function anhangExt(name = '') {
  const m = String(name).toLowerCase().match(/\.([a-z0-9]+)(?:[?#]|$)/);
  return m ? m[1] : '';
}
function AnhangBadge({ name }) {
  const ext = anhangExt(name);
  const farbe = ext === 'pdf' ? '#c0392b'
    : (ext === 'doc' || ext === 'docx') ? '#2b579a'
    : /^(jpe?g|png|webp|gif|heic|tiff?)$/.test(ext) ? '#0f8a5f' : '#6b7280';
  return <span style={{ display: 'inline-block', fontSize: 9, fontWeight: 800, letterSpacing: 0.4, color: '#fff', background: farbe, borderRadius: 4, padding: '1px 5px' }}>{ext ? ext.toUpperCase() : 'DATEI'}</span>;
}
// Ein Anhang als klickbarer Eintrag. Portal-Links tragen den Token → direkt als
// <a> öffnen. Interne Links sind login-geschützt (a.auth) → openAnhang() holt per
// authentifiziertem Fetch eine frische Signed URL und öffnet sie.
function anhangUrl(a) { return a?.url || a?.download_url || null; }
function AnhangItem({ a, index }) {
  const name = a?.dateiname || a?.name || `Anhang ${index + 1}`;
  const url = anhangUrl(a);
  if (!url) return null;
  const style = { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, padding: '4px 0', color: '#1b3f80', cursor: 'pointer', background: 'none', border: 0, textAlign: 'left', fontFamily: 'inherit' };
  const inner = <><AnhangBadge name={name} /><span style={{ textDecoration: 'underline' }}>{name}</span><span aria-hidden="true">⬇</span></>;
  if (a.auth) return <button type="button" style={style} onClick={() => openAnhang(url)}>{inner}</button>;
  return <a href={url} target="_blank" rel="noreferrer" style={{ ...style, textDecoration: 'none' }}>{inner}</a>;
}

/* ── Teilbarer Unterlagen-Link: pro Anhang „Link zum Teilen" + Widerrufen-Liste ──
   Der /u/:token-Link läuft 30 Tage, erzeugt beim Aufruf eine frische Signed URL
   (kein Login, kein Portal-Token) und zeigt NUR die Datei. Funktioniert im Portal
   (Token in a.url) und intern (a.auth → Bearer). */
function anhangEndpoint(a) {
  const u = anhangUrl(a) || '';
  const m = u.match(/\/api\/anhaenge\/([^/?#]+)\/(\d+)/);
  if (!m) return null;
  const tk = u.match(/[?&]token=([^&]+)/);
  return { base: `/api/anhaenge/${m[1]}/${m[2]}`, token: tk ? tk[1] : null, auth: !!a.auth };
}
function shareUrlVon(token) {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/u/${token}`;
}
function ShareControls({ a }) {
  const ep = anhangEndpoint(a);
  const [open, setOpen] = useState(false);
  const [shares, setShares] = useState(null);
  const [busy, setBusy] = useState(false);
  const [kopiert, setKopiert] = useState(null);
  if (!ep) return null;
  const suffix = ep.token ? `?token=${ep.token}` : '';

  async function laden() {
    try { const r = await anhangShareRequest(`${ep.base}/shares${suffix}`, { auth: ep.auth }); setShares(r.shares || []); }
    catch { setShares([]); }
  }
  async function erzeugen() {
    setBusy(true);
    try {
      const r = await anhangShareRequest(`${ep.base}/share${suffix}`, { method: 'POST', auth: ep.auth });
      if (!open) setOpen(true);
      await laden();
      const link = shareUrlVon(r.share.share_token);
      try { await navigator.clipboard?.writeText(link); setKopiert(r.share.id); setTimeout(() => setKopiert(null), 2500); } catch { /* clipboard evtl. blockiert */ }
    } catch (e) { alert(e.message || 'Link konnte nicht erzeugt werden.'); }
    finally { setBusy(false); }
  }
  async function widerrufen(id) {
    if (!window.confirm('Diesen Teil-Link widerrufen? Er funktioniert danach nicht mehr.')) return;
    try { await anhangShareRequest(`/api/anhaenge/shares/${id}/widerrufen${suffix}`, { method: 'POST', auth: ep.auth }); await laden(); }
    catch (e) { alert(e.message); }
  }
  function toggle() { const next = !open; setOpen(next); if (next && shares === null) laden(); }

  const aktive = (shares || []).filter(s => !s.widerrufen_am);
  return (
    <div style={{ marginTop: 2 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <button type="button" onClick={erzeugen} disabled={busy}
          style={{ fontSize: 11.5, color: '#1b3f80', background: 'none', border: 0, padding: 0, cursor: 'pointer', textDecoration: 'underline' }}>
          {busy ? '…' : '🔗 Link zum Teilen'}
        </button>
        <button type="button" onClick={toggle}
          style={{ fontSize: 11, color: '#9a9994', background: 'none', border: 0, padding: 0, cursor: 'pointer' }}>
          {open ? 'Links ausblenden' : (aktive.length ? `${aktive.length} Link${aktive.length > 1 ? 's' : ''}` : 'Links')}
        </button>
      </div>
      {open && shares && (
        <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {shares.length === 0 && <span style={{ fontSize: 11, color: '#9a9994' }}>Noch keine Links erzeugt.</span>}
          {shares.map(s => {
            const link = shareUrlVon(s.share_token);
            const abgelaufen = s.gueltig_bis && new Date(s.gueltig_bis) < new Date();
            const tot = !!s.widerrufen_am || abgelaufen;
            return (
              <div key={s.id} style={{ fontSize: 11, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', opacity: tot ? 0.55 : 1 }}>
                <input readOnly value={link} onFocus={e => e.target.select()}
                  style={{ flex: '1 1 220px', minWidth: 160, fontSize: 11, border: '1px solid #ececea', borderRadius: 6, padding: '3px 6px', color: tot ? '#9a9994' : '#0a0a0a', textDecoration: tot ? 'line-through' : 'none' }} />
                {!tot && <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(link); setKopiert(s.id); setTimeout(() => setKopiert(null), 2000); } catch {} }}
                  style={{ fontSize: 11, background: 'none', border: 0, color: '#1b3f80', cursor: 'pointer' }}>{kopiert === s.id ? '✓ kopiert' : 'kopieren'}</button>}
                {s.widerrufen_am ? <span style={{ color: '#b91c1c' }}>widerrufen</span>
                  : abgelaufen ? <span style={{ color: '#b45309' }}>abgelaufen</span>
                  : <button type="button" onClick={() => widerrufen(s.id)} style={{ fontSize: 11, background: 'none', border: 0, color: '#b91c1c', cursor: 'pointer' }}>widerrufen</button>}
                <span style={{ color: '#9a9994' }}>· {s.aufrufe || 0}×</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ── Status-Bucket (interner Fortschritt) ── */
export function portalStatusBucket(notiz) {
  if (!notiz) return 'neu';
  if (notiz.status === 'abgesagt') return 'abgesagt';
  if (notiz.vg_vereinbart_am) return 'vg';
  if (notiz.kunde_kontaktiert) return 'vorgestellt';
  if (['kontaktiert', 'interessiert'].includes(notiz.status)) return 'vorqual';
  return 'neu';
}
export const BUCKET_LABEL = { neu: 'Neu', vorqual: 'In Vorqualifizierung', vorgestellt: 'Vorgestellt', vg: 'VG vereinbart', abgesagt: 'Abgesagt' };
export const BUCKET_COLOR = { neu: '#6b7280', vorqual: '#1e40af', vorgestellt: '#5b21b6', vg: '#166534', abgesagt: '#b91c1c' };

/* ── Kundenfeedback-Status: exakt die DB-Werte aus talentone_bewerber_kundenfeedback.status ── */
export const FEEDBACK_OPTIONS = [
  { key: 'neu', label: 'Neu' },
  { key: 'interessant', label: 'Interessant' },
  { key: 'vorstellungsgespraech', label: 'Vorstellungsgespräch' },
  { key: 'eingestellt', label: 'Eingestellt' },
  { key: 'absage', label: 'Absage' },
  { key: 'absage_nach_vg', label: 'Absage nach Vorstellung' },
  { key: 'ungeeignet', label: 'Ungeeignet' },
];
// Erklärt die beiden Absage-Arten (Dropdown-Tooltip).
export const FEEDBACK_HINWEIS = 'Absage = ohne Gespräch · Absage nach Vorstellung = nach Gespräch';
const FEEDBACK_LABEL = { neu: 'Neu', interessant: 'Interessant', vorstellungsgespraech: 'Vorstellungsgespräch', eingestellt: 'Eingestellt', ungeeignet: 'Ungeeignet', absage: 'Absage', absage_nach_vg: 'Absage nach Vorstellung', abgesagt: 'Absage' };
const FEEDBACK_COLOR = { interessant: '#1e40af', vorstellungsgespraech: '#5b21b6', eingestellt: '#166534', absage: '#b91c1c', absage_nach_vg: '#b91c1c', abgesagt: '#b91c1c', ungeeignet: '#b45309' };
// Normalisiert auf die Filter-/Dropdown-Werte (abgesagt→absage, leer→neu).
// 'absage_nach_vg' bleibt ein EIGENER Wert (nicht auf 'absage' zusammenziehen).
export function feedbackStatusOf(b) { const s = b?.feedback?.status || 'neu'; return s === 'abgesagt' ? 'absage' : s; }
// „Abgelehnt" = Kundenfeedback Ungeeignet, Absage oder Absage nach Vorstellung.
const ABGELEHNT_FB = new Set(['ungeeignet', 'absage', 'absage_nach_vg']);
export function istAbgelehnt(b) { return ABGELEHNT_FB.has(feedbackStatusOf(b)); }
// Zweite Chip-Reihe „Mein Feedback" (Kundenfeedback, Absage-Arten zusammengefasst).
const FEEDBACK_CHIPS = [
  { key: 'neu', label: 'Neu' },
  { key: 'interessant', label: 'Interessant' },
  { key: 'vorstellungsgespraech', label: 'Vorstellungsgespräch' },
  { key: 'eingestellt', label: 'Eingestellt' },
  { key: 'abgelehnt', label: 'Abgelehnt' },
];
function feedbackChipOf(b) { return istAbgelehnt(b) ? 'abgelehnt' : feedbackStatusOf(b); }
// Abgeleiteter Bearbeitungsstatus (NICHT bewerber_notizen.status). Erster Treffer gilt.
export const BEARBEITUNG = [
  { key: 'neu', label: 'Neu', color: '#6b7280' },
  { key: 'in_bearbeitung', label: 'In Bearbeitung', color: '#6b7280' },
  { key: 'kontaktversuch', label: 'Kontaktversuch', color: '#b45309' },
  { key: 'vorqualifiziert', label: 'Vorqualifiziert', color: '#1e40af' },
  { key: 'vorgestellt', label: 'Vorgestellt', color: '#5b21b6' },
  { key: 'vg', label: 'VG vereinbart', color: '#166534' },
  { key: 'eingestellt', label: 'Eingestellt', color: '#166534' },
];
const BEARB_BY_KEY = Object.fromEntries(BEARBEITUNG.map(x => [x.key, x]));
// Einheitliche Bedingung „eingestellt": intern eingestellt='ja' ODER Kundenfeedback-Status 'eingestellt'.
// Gleiche Bedingung wie der Einstellungsgarantie-Zähler (Backend jobs.js / Portal LaufzeitKachel).
export function istEingestellt(b) {
  return b?.notiz?.eingestellt === 'ja' || (b?.feedback?.status || null) === 'eingestellt';
}
// Kundenfeedback-Status, die eine echte Vorstellung belegen (siehe Backend
// bewerber-bearbeitung.js): 'absage'/'ungeeignet' allein heben NICHT auf „Vorgestellt".
const VORGESTELLT_FB = new Set(['interessant', 'vorstellungsgespraech', 'absage_nach_vg', 'eingestellt']);
export function bearbeitungStatus(b) {
  const n = b?.notiz || {};
  const fb = b?.feedback?.status || null;
  const fbVgDatum = b?.feedback?.vorstellungsgespraech_am || null;
  const av = Array.isArray(n.anrufversuche) ? n.anrufversuche.filter(a => a?.datum) : [];
  if (istEingestellt(b)) return { key: 'eingestellt' };
  if (n.vg_vereinbart_am || fb === 'vorstellungsgespraech' || fbVgDatum) return { key: 'vg' };
  if (n.kunde_kontaktiert || VORGESTELLT_FB.has(fb)) return { key: 'vorgestellt' };
  if (n.nw_kontaktiert || av.some(a => a.erreicht === true || a.ergebnis === 'erreicht')) return { key: 'vorqualifiziert' };
  if (av.length > 0) return { key: 'kontaktversuch', n: av.length };
  const check = n.kriterien_check || {};
  const hatCheck = Object.values(check).some(v => v === true || v === false);
  if (n.ampel || (n.notizen && String(n.notizen).trim()) || hatCheck || (b?.kommentare || []).length > 0) return { key: 'in_bearbeitung' };
  return { key: 'neu' };
}
export function bearbeitungLabel(b) { const s = bearbeitungStatus(b); return s.key === 'kontaktversuch' ? `Kontaktversuch (${s.n}×)` : BEARB_BY_KEY[s.key].label; }

// Kurzlabel für den Status eines (früheren) Eingangs: Kundenfeedback falls gesetzt, sonst Bearbeitung.
export function eingangStatusLabel(b) {
  const fb = b?.feedback?.status;
  if (fb && fb !== 'neu') return FEEDBACK_LABEL[feedbackStatusOf(b)] || fb;
  return bearbeitungLabel(b);
}
// „02.10. (Absage), 30.09. (Ungeeignet)" — die übergebenen (anderen) Eingänge derselben Person.
export function fruehereEingaengeText(others) {
  return (others || [])
    .slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map(x => `${new Date(x.created_at).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} (${eingangStatusLabel(x)})`)
    .join(', ');
}

/* ── Gesellenwerk-Badge (NUR intern): GW · vorgeschlagen / vorgemerkt ✓ / … ── */
const GW_BADGE_STATUS = {
  vorgeschlagen: { label: 'GW · vorgeschlagen', color: '#92400e', bg: '#fef3c7' },
  uebertragen: { label: 'GW · übertragen', color: '#1e40af', bg: '#dbeafe' },
  zurueckgezogen: { label: 'GW · zurückgezogen', color: '#6b7280', bg: '#f3f4f6' },
};
export function gwBadgeInfo(gw) {
  if (!gw) return null;
  if (gw.status === 'vorgemerkt') {
    return gw.einwilligung
      ? { label: 'GW · vorgemerkt ✓', color: '#166534', bg: '#dcfce7' }
      : { label: 'GW · vorgemerkt (ohne Einwilligung)', color: '#92400e', bg: '#fef3c7' };
  }
  return GW_BADGE_STATUS[gw.status] || null;
}
function GwBadge({ gw, compact }) {
  const info = gwBadgeInfo(gw);
  if (!info) return null;
  return <span title={info.label} style={{ display: 'inline-block', fontSize: 10, fontWeight: 700, background: info.bg, color: info.color, borderRadius: 100, padding: '1px 6px', whiteSpace: 'nowrap' }}>{compact ? 'GW' : info.label}</span>;
}

// Standardsatz für die Telefon-Einwilligung (wortgleich in Dialog + neben der Checkbox).
const GW_EINWILLIGUNG_SATZ = 'Darf ich Sie vormerken, damit wir uns melden, wenn andere Betriebe in Ihrer Region passende Stellen haben?';

/* Dialog „Für Gesellenwerk vormerken" — Grund/Notiz + Telefon-Einwilligung. */
function GwDialog({ bewerbung, onClose, onSubmit }) {
  const [notiz, setNotiz] = useState('');
  const [telefon, setTelefon] = useState(false);
  const [busy, setBusy] = useState(false);
  const vorhanden = bewerbung?.gesellenwerk || null;
  async function submit() {
    setBusy(true);
    try { await onSubmit({ notiz: notiz.trim() || null, einwilligung_telefon: telefon }); onClose(); }
    catch (e) { alert(e.message); setBusy(false); }
  }
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 140, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, width: 460, maxWidth: '100%', padding: 22, boxShadow: '0 10px 40px rgba(0,0,0,0.2)' }}>
        <h3 style={{ margin: '0 0 4px', fontSize: 17 }}>Für Gesellenwerk vormerken</h3>
        <p style={{ margin: '0 0 14px', fontSize: 12, color: '#5a5955' }}>{bewerbung?.name || 'Kandidat'}{vorhanden ? ' · bereits im Pool, wird aktualisiert' : ''}</p>
        <label style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>Grund / Notiz</label>
        <textarea value={notiz} onChange={e => setNotiz(e.target.value)} rows={3} placeholder="Warum passt die Person grundsätzlich? (optional)"
          style={{ width: '100%', boxSizing: 'border-box', padding: 10, border: '1px solid #e0e0dd', borderRadius: 8, fontSize: 13, resize: 'vertical' }} />
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 14, cursor: 'pointer' }}>
          <input type="checkbox" checked={telefon} onChange={e => setTelefon(e.target.checked)} style={{ marginTop: 3 }} />
          <span style={{ fontSize: 13 }}>
            <strong>Einwilligung am Telefon eingeholt</strong>
            <span style={{ display: 'block', fontSize: 12, color: '#5a5955', marginTop: 2, fontStyle: 'italic' }}>„{GW_EINWILLIGUNG_SATZ}"</span>
          </span>
        </label>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 18 }}>
          <button onClick={onClose} disabled={busy} style={{ padding: '8px 14px', border: '1px solid #ececea', borderRadius: 8, background: '#fff', cursor: 'pointer', fontSize: 13 }}>Abbrechen</button>
          <button onClick={submit} disabled={busy} style={{ padding: '8px 16px', border: 'none', borderRadius: 8, background: '#0a0a0a', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: 13 }}>{busy ? 'Speichert…' : 'Vormerken'}</button>
        </div>
      </div>
    </div>
  );
}

/* ── Ampel ── */
export const AMPELN = [
  { key: 'gruen', label: 'Grün', color: '#16a34a' },
  { key: 'gelb',  label: 'Gelb', color: '#d97706' },
  { key: 'rot',   label: 'Rot',  color: '#dc2626' },
  { key: 'offen', label: 'Offen', color: '#9a9994' },
];
const AMPEL_FARBE = Object.fromEntries(AMPELN.map(a => [a.key, a.color]));
export function ampelOf(notiz) { const a = notiz?.ampel; return (a === 'gruen' || a === 'gelb' || a === 'rot') ? a : 'offen'; }
export function ampelVerteilung(bewerbungen) {
  const c = { gruen: 0, gelb: 0, rot: 0, offen: 0 };
  for (const b of bewerbungen) c[ampelOf(b.notiz)]++;
  return c;
}

export function hatKriterien(struktur) {
  return !!struktur && ((struktur.ko || []).length + (struktur.muss || []).length + (struktur.wunsch || []).length) > 0;
}
export function trefferText(struktur, check) {
  // Punkt 4: ohne definierte Kriterien kein „0/0" — einfach „–".
  if (!struktur || ((struktur.ko || []).length + (struktur.muss || []).length) === 0) return '–';
  const c = check || {};
  const z = arr => { const total = (arr || []).length; const ja = (arr || []).filter(i => c[i.id] === true).length; return `${ja}/${total}`; };
  return `KO ${z(struktur.ko)} · Muss ${z(struktur.muss)}`;
}

// Lesbare Funnel-Fragetitel für Stummel aus dem Funnel-Export.
const FRAGE_TITEL = { 'bei uns erwarten?': 'Was erwartest du von uns?' };
function frageTitel(txt) { const s = (txt || '').trim(); return FRAGE_TITEL[s.toLowerCase()] || s; }

function initialen(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '–';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
// Sticky: Kopfzeile oben, Name-Spalte links. Volle Arbeitsliste scrollt nur im Container.
const thBase = { padding: '8px 10px', textAlign: 'left', fontSize: 11, letterSpacing: 0.05, textTransform: 'uppercase', color: '#5a5955', whiteSpace: 'nowrap', background: '#fafaf8', position: 'sticky', top: 0, zIndex: 2, borderBottom: '1px solid #ececea' };
const thName = { ...thBase, left: 0, zIndex: 3 };
const tdBase = { padding: '8px 10px', fontSize: 12, verticalAlign: 'middle', whiteSpace: 'nowrap', borderBottom: '1px solid #f1f1ee' };
const tdName = { ...tdBase, position: 'sticky', left: 0, background: '#fff', zIndex: 1, borderRight: '1px solid #eceae6' };
// Dezente Spaltengruppen-Überschrift (zweite, obere Kopfzeile).
const schattenName = { boxShadow: '6px 0 8px -6px rgba(0,0,0,0.22)' };
const thGroup = { ...thBase, top: 0, padding: '3px 10px', fontSize: 10, letterSpacing: 0, textTransform: 'none', color: '#9a9994', fontWeight: 700 };

/* ── Sortierung (Punkt 4) ── */
const AMPEL_ORDER = { gruen: 0, gelb: 1, rot: 2, offen: 3 };
// Vergleichsfunktion für eine Spalte; leere Werte wandern IMMER ans Ende (richtungsunabhängig).
function makeComparator(col, dir) {
  const s = dir === 'desc' ? -1 : 1;
  return (x, y) => {
    const a = col.sortVal(x), b = col.sortVal(y);
    const ea = a === '' || a == null, eb = b === '' || b == null;
    if (ea && eb) return 0;
    if (ea) return 1;
    if (eb) return -1;
    let c;
    if (col.sortType === 'num' || col.sortType === 'date') c = a - b;
    else {
      const na = /^\d+$/.test(String(a)), nb = /^\d+$/.test(String(b));
      c = (na && nb) ? Number(a) - Number(b) : String(a).localeCompare(String(b), 'de', { sensitivity: 'base' });
    }
    return s * c;
  };
}
// Sortierbarer Spaltenkopf.
// Lange Kopfzeilen (Funnel-Fragen, Vorqual-Felder) brechen auf max. zwei Zeilen um
// statt abgeschnitten zu werden; der volle Text steht im Tooltip.
const thUmbruch = { whiteSpace: 'normal', maxWidth: 260, verticalAlign: 'bottom', lineHeight: 1.3, textTransform: 'none', fontSize: 11.5, letterSpacing: 0, fontWeight: 600 };
// Breite so wählen, dass der Text in zwei Zeilen passt (Obergrenze 260 px, dann … + Tooltip).
const umbruchBreite = (label) => Math.min(260, Math.max(110, Math.ceil(String(label || '').length / 2) * 7.4 + 34));
const zweiZeilen = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word' };
function Th({ col, sort, onSort, top }) {
  const active = sort?.key === col.id;
  const sortable = col.sortable !== false;
  const arrow = active ? (sort.dir === 'asc' ? '▲' : '▼') : (sortable ? '⇅' : '');
  const pfeil = arrow && <span style={{ marginLeft: 4, fontSize: 9, color: active ? '#1b3f80' : '#cfcdc7', flexShrink: 0 }}>{arrow}</span>;
  return (
    <th className={col.cls} title={col.title || col.label}
      style={{ ...thBase, top, ...(col.umbruch ? { ...thUmbruch, minWidth: umbruchBreite(col.label) } : {}), ...(col.thStyle || {}), cursor: sortable ? 'pointer' : 'default', userSelect: 'none' }}
      onClick={sortable ? () => onSort(col.id) : undefined}>
      {col.umbruch
        ? <span style={{ display: 'flex', alignItems: 'flex-end' }}><span style={zweiZeilen}>{col.label}</span>{pfeil}</span>
        : <>{col.label}{pfeil}</>}
    </th>
  );
}

/* ── Spaltenansicht (Sichtbarkeit + Reihenfolge) ── */
// Funnel-Frage, die den Standort abfragt → eigene Spalte „Standort".
const STANDORT_RE = /standort|filiale|niederlassung/i;
// Funnel-Fragen mit wenig Aussagewert als Spalte → standardmäßig ausgeblendet.
const WENIG_WERT_RE = /erwartest du von uns|erwarten sie von uns|bei uns erwarten/i;
function istLeerWert(v) { return v == null || v === 0 || String(v).trim() === ''; }
function standardSichtbar(c) { return !c.standardAus && !c.leer; }
// Gespeicherte Ansicht { reihenfolge: alle Ids, ausgeblendet: Ids, auto: Ids } auf die aktuellen Spalten anwenden.
// Unbekannte Ids (z. B. entfallene Funnel-Fragen) fallen weg; neue Spalten landen an
// ihrer Standardposition (hinter ihrem Standard-Vorgänger) mit Standard-Sichtbarkeit.
export function wendeAnsichtAn(cols, ansicht) {
  if (!ansicht || !Array.isArray(ansicht.reihenfolge)) return cols.map(col => ({ col, sichtbar: standardSichtbar(col) }));
  const byId = new Map(cols.map(c => [c.id, c]));
  const bekannt = new Set(ansicht.reihenfolge.filter(id => byId.has(id)));
  const aus = new Set(Array.isArray(ansicht.ausgeblendet) ? ansicht.ausgeblendet : []);
  // auto = beim Speichern nur wegen „bisher leer" aus und nicht angefasst → folgt weiter
  // der Standardregel (erscheint, sobald ein Bewerber dort einen Wert hat).
  const auto = new Set(Array.isArray(ansicht.auto) ? ansicht.auto : []);
  const ids = [...bekannt];
  cols.forEach((c, i) => {
    if (bekannt.has(c.id)) return;
    let pos = 0;
    for (let k = i - 1; k >= 0; k--) { const at = ids.indexOf(cols[k].id); if (at >= 0) { pos = at + 1; break; } }
    ids.splice(pos, 0, c.id);
  });
  return ids.map(id => {
    const col = byId.get(id);
    // gespeichert: sichtbar, außer ausgeblendet · neu hinzugekommen: Standard
    const sichtbar = !bekannt.has(id) || auto.has(id) ? standardSichtbar(col) : !aus.has(id);
    return { col, sichtbar };
  });
}

const GRUPPE_LABEL = { funnel: 'Funnel', vorqual: 'Vorqual', eigene: 'Eigene Spalte', intern: 'Intern' };
/* Panel „Spalten": Haken = sichtbar, Reihenfolge per Ziehen oder Pfeilen.
   Kunde: speichern für alle Stellen oder nur diese Stelle. Intern: nur für mich. */
function SpaltenPanel({ eintraege, intern, quelle, primary, onClose, onSave, onFuerKunden, gibtEsBeimKunden, firmenname }) {
  const [liste, setListe] = useState(() => eintraege.map(e => ({ id: e.col.id, label: e.col.label, gruppe: e.col.gruppe, leer: e.col.leer, leerKunde: e.col.leerKunde, beimKunden: gibtEsBeimKunden ? gibtEsBeimKunden(e.col) : true, hinweis: e.col.hinweis, title: e.col.title, sichtbar: e.sichtbar })));
  const [kundenMeldung, setKundenMeldung] = useState(null);
  const [ebene, setEbene] = useState(quelle === 'stelle' ? 'stelle' : 'kunde');
  const [busy, setBusy] = useState(false);
  const [zieh, setZieh] = useState(null);
  const verschiebe = (von, nach) => setListe(l => {
    if (nach < 0 || nach >= l.length || von === nach) return l;
    const n = [...l]; const [x] = n.splice(von, 1); n.splice(nach, 0, x); return n;
  });
  const setSichtbar = (id, v) => setListe(l => l.map(x => x.id === id ? { ...x, sichtbar: v, angefasst: true } : x));
  const alle = (v) => setListe(l => l.map(x => ({ ...x, sichtbar: v, angefasst: true })));
  async function speichern(neu) {
    setBusy(true);
    try { await onSave(neu, ebene); onClose(); }
    catch (e) { alert(e.message || 'Speichern fehlgeschlagen.'); setBusy(false); }
  }
  // „Für Kunden übernehmen": aktuelle (auch ungespeicherte) Auswahl als Kunden-Standard.
  // Nur Spalten, die es im Portal gibt; „bisher leer" + unangetastet bleibt automatisch.
  async function fuerKunden() {
    const k = liste.filter(x => x.beimKunden);
    // Beim Kunden noch leer + hier nicht angefasst → folgt der Standardregel (erscheint mit dem ersten Wert).
    const autoK = x => x.leerKunde && !x.angefasst;
    const sichtbarAnz = k.filter(x => x.sichtbar && !autoK(x)).length;
    const ok = window.confirm(`Diese Spaltenauswahl (${sichtbarAnz + 1} Spalten inkl. Name) als Standard für ${firmenname || 'den Kunden'} im Kundenportal speichern?\n\nGilt für alle Stellen des Kunden ohne eigene Auswahl. Eine eigene Auswahl dieser Stelle wird entfernt. Interne Arbeits-Spalten werden nicht übernommen.`);
    if (!ok) return;
    setBusy(true); setKundenMeldung(null);
    try {
      await onFuerKunden({
        reihenfolge: k.map(x => x.id),
        ausgeblendet: k.filter(x => !x.sichtbar && !autoK(x)).map(x => x.id),
        auto: k.filter(autoK).map(x => x.id),
      });
      setKundenMeldung('✓ Für den Kunden übernommen. Das Portal zeigt die Auswahl ab dem nächsten Laden.');
    } catch (e) { setKundenMeldung(`Fehler: ${e?.body?.error || e?.message || 'Speichern fehlgeschlagen.'}`); }
    setBusy(false);
  }
  const btn = { padding: '8px 14px', border: '1px solid #ececea', borderRadius: 8, background: '#fff', cursor: 'pointer', fontSize: 13 };
  const pfeil = { width: 24, height: 24, border: '1px solid #e0e0dd', borderRadius: 6, background: '#fff', cursor: 'pointer', fontSize: 11, lineHeight: 1, padding: 0 };
  const anzahlSichtbar = liste.filter(x => x.sichtbar).length;
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 140, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, width: 480, maxWidth: '100%', maxHeight: '88vh', display: 'flex', flexDirection: 'column', boxShadow: '0 10px 40px rgba(0,0,0,0.2)' }}>
        <div style={{ padding: '18px 20px 10px' }}>
          <h3 style={{ margin: '0 0 4px', fontSize: 17 }}>Spalten anpassen</h3>
          <p style={{ margin: 0, fontSize: 12, color: '#5a5955' }}>
            Haken = sichtbar. Reihenfolge per Ziehen (⋮⋮) oder Pfeilen. „Name" steht immer vorne.
            {' '}<span style={{ color: '#9a9994' }}>{anzahlSichtbar} von {liste.length} sichtbar · </span>
            <button type="button" onClick={() => alle(true)} style={{ background: 'none', border: 0, padding: 0, color: '#1b3f80', cursor: 'pointer', fontSize: 12, textDecoration: 'underline' }}>alle an</button>
            {' · '}
            <button type="button" onClick={() => alle(false)} style={{ background: 'none', border: 0, padding: 0, color: '#1b3f80', cursor: 'pointer', fontSize: 12, textDecoration: 'underline' }}>alle aus</button>
          </p>
        </div>
        <div style={{ overflowY: 'auto', padding: '0 12px', borderTop: '1px solid #f1f1ee', borderBottom: '1px solid #f1f1ee' }}>
          {liste.map((x, i) => (
            <div key={x.id} draggable
              onDragStart={e => { setZieh(i); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', x.id); } catch { /* ignore */ } }}
              onDragOver={e => { e.preventDefault(); if (zieh !== null && zieh !== i) { verschiebe(zieh, i); setZieh(i); } }}
              onDragEnd={() => setZieh(null)}
              style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 6px', borderBottom: '1px solid #f6f6f3', background: zieh === i ? '#f3f6fb' : '#fff', opacity: x.sichtbar ? 1 : 0.6 }}>
              <span title="Ziehen zum Verschieben" style={{ cursor: 'grab', color: '#b9b7b1', fontSize: 13, userSelect: 'none', width: 12 }}>⋮⋮</span>
              <input type="checkbox" checked={x.sichtbar} onChange={e => setSichtbar(x.id, e.target.checked)} id={`sp-${i}`} />
              <label htmlFor={`sp-${i}`} title={x.title || x.label} style={{ flex: 1, minWidth: 0, fontSize: 13, cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {x.label}
                {GRUPPE_LABEL[x.gruppe] && <span style={{ marginLeft: 6, fontSize: 10, color: '#9a9994' }}>{GRUPPE_LABEL[x.gruppe]}</span>}
                {x.leer && <span style={{ marginLeft: 6, fontSize: 10, color: '#b45309' }}>bisher leer</span>}
                {!x.leer && x.hinweis && <span style={{ marginLeft: 6, fontSize: 10, color: '#9a9994' }}>{x.hinweis}</span>}
              </label>
              <button type="button" style={pfeil} disabled={i === 0} onClick={() => verschiebe(i, i - 1)} title="nach oben">▲</button>
              <button type="button" style={pfeil} disabled={i === liste.length - 1} onClick={() => verschiebe(i, i + 1)} title="nach unten">▼</button>
            </div>
          ))}
        </div>
        <div style={{ padding: '12px 20px 16px' }}>
          {intern ? (
            <>
              <p style={{ margin: '0 0 10px', fontSize: 12, color: '#5a5955' }}>„Speichern" gilt nur für dich (in diesem Browser) und ändert nichts an der Ansicht des Kunden.</p>
              {onFuerKunden && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '0 0 12px', padding: '8px 10px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8 }}>
                  <button type="button" disabled={busy} onClick={fuerKunden}
                    title="Aktuelle Auswahl als Kunden-Standard im Portal speichern (mit Rückfrage)"
                    style={{ ...btn, padding: '6px 12px', borderColor: '#d97706', color: '#92400e', fontWeight: 700, background: '#fff' }}>Für Kunden übernehmen</button>
                  <span style={{ fontSize: 11.5, color: kundenMeldung?.startsWith('Fehler') ? '#b91c1c' : '#92400e', flex: 1, minWidth: 160 }}>
                    {kundenMeldung || 'Speichert diese Auswahl als Standard im Kundenportal (ohne interne Spalten).'}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div style={{ display: 'flex', gap: 16, margin: '0 0 10px', fontSize: 13 }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}><input type="radio" checked={ebene === 'kunde'} onChange={() => setEbene('kunde')} /> Für alle Stellen</label>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}><input type="radio" checked={ebene === 'stelle'} onChange={() => setEbene('stelle')} /> Nur für diese Stelle</label>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <button type="button" disabled={busy} onClick={() => speichern(null)} style={{ ...btn, color: '#5a5955' }} title="Gespeicherte Auswahl löschen und Standardansicht nutzen">Standard wiederherstellen</button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" disabled={busy} onClick={onClose} style={btn}>Abbrechen</button>
              <button type="button" disabled={busy} onClick={() => speichern({ reihenfolge: liste.map(x => x.id), ausgeblendet: liste.filter(x => !x.sichtbar && !(x.leer && !x.angefasst)).map(x => x.id), auto: liste.filter(x => !x.sichtbar && x.leer && !x.angefasst).map(x => x.id) })}
                style={{ ...btn, border: 'none', background: '#0a0a0a', color: '#fff', fontWeight: 700 }}>{busy ? 'Speichert…' : 'Speichern'}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
// Filter-Typ aus einem Vorqual-Feld ableiten (Punkt 5).
function filterForFeld(f, valFn) {
  if (f.typ === 'janein' || f.typ === 'ja_nein') return { type: 'select', val: valFn };
  if (f.typ === 'select' && Array.isArray(f.optionen) && f.optionen.length) return { type: 'select', val: valFn };
  if (f.validierung === 'plz') return { type: 'plz', val: valFn };
  if (f.typ === 'datum') return undefined;
  return { type: 'text', val: valFn };
}

/* ── Filter-Leiste je Spalte (Punkt 5): Select/Ja-Nein = Mehrfachauswahl,
   Text = „enthält", PLZ = Präfix. Aktive Filter als Chips mit Editor-Popover. ── */
function FilterBar({ cols, bewerbungen, filters, setFilters, primary }) {
  const [menu, setMenu] = useState(false);
  const [edit, setEdit] = useState(null);
  const available = cols.filter(c => filters[c.id] === undefined);
  const distinct = (c) => [...new Set(bewerbungen.map(b => String(c.filter.val(b) ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de', { sensitivity: 'base' }));
  const summary = (c) => {
    const v = filters[c.id];
    if (c.filter.type === 'select') return (Array.isArray(v) && v.length) ? (v.length > 2 ? `${v.length} Werte` : v.join(', ')) : 'alle';
    return v ? `„${v}"` : '…';
  };
  const setVal = (id, v) => setFilters(f => ({ ...f, [id]: v }));
  const remove = (id) => { setFilters(f => { const n = { ...f }; delete n[id]; return n; }); setEdit(e => e === id ? null : e); };
  const pop = { position: 'absolute', top: '100%', left: 0, marginTop: 4, zIndex: 30, background: '#fff', border: '1px solid #e0e0dd', borderRadius: 10, boxShadow: '0 6px 24px rgba(0,0,0,0.14)', padding: 10, minWidth: 180, maxHeight: 280, overflowY: 'auto' };
  if (!cols.length) return null;
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
      {Object.keys(filters).map(id => {
        const c = cols.find(x => x.id === id);
        if (!c) return null;
        return (
          <span key={id} style={{ position: 'relative', display: 'inline-flex' }}>
            <button onClick={() => setEdit(e => e === id ? null : id)}
              style={{ fontSize: 12, padding: '4px 10px', borderRadius: '100px 0 0 100px', border: `1.5px solid ${primary}`, borderRight: 'none', background: '#fff', color: primary, cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap' }}>
              {c.filterLabel || c.label}: {summary(c)} ▾
            </button>
            <button onClick={() => remove(id)} title="Filter entfernen"
              style={{ fontSize: 12, padding: '4px 8px', borderRadius: '0 100px 100px 0', border: `1.5px solid ${primary}`, background: '#fff', color: primary, cursor: 'pointer' }}>×</button>
            {edit === id && (
              <div style={pop}>
                {c.filter.type === 'select' ? (
                  distinct(c).length ? distinct(c).map(v => {
                    const on = Array.isArray(filters[id]) && filters[id].includes(v);
                    return (
                      <label key={v} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5, padding: '2px 0', cursor: 'pointer' }}>
                        <input type="checkbox" checked={on} onChange={() => { const cur = Array.isArray(filters[id]) ? filters[id] : []; setVal(id, on ? cur.filter(x => x !== v) : [...cur, v]); }} />
                        <span>{v}</span>
                      </label>
                    );
                  }) : <div style={{ fontSize: 12, color: '#9a9994' }}>Keine Werte.</div>
                ) : (
                  <input autoFocus value={filters[id] || ''} onChange={e => setVal(id, e.target.value)}
                    placeholder={c.filter.type === 'plz' ? 'Präfix, z.B. 97' : 'enthält…'} inputMode={c.filter.type === 'plz' ? 'numeric' : undefined}
                    style={{ width: 150, fontSize: 13, padding: '5px 7px', border: '1px solid #e0e0dd', borderRadius: 6 }} />
                )}
                <div style={{ textAlign: 'right', marginTop: 6 }}>
                  <button onClick={() => setEdit(null)} style={{ fontSize: 11, background: 'transparent', border: 'none', color: '#5a5955', cursor: 'pointer' }}>fertig</button>
                </div>
              </div>
            )}
          </span>
        );
      })}
      {available.length > 0 && (
        <span style={{ position: 'relative' }}>
          <button onClick={() => setMenu(m => !m)}
            style={{ fontSize: 12, padding: '4px 11px', borderRadius: 100, border: '1px dashed #c9c7c1', background: '#fafaf8', cursor: 'pointer', color: '#5a5955' }}>+ Filter</button>
          {menu && (
            <div style={pop}>
              {available.map(c => (
                <button key={c.id} onClick={() => { setFilters(f => ({ ...f, [c.id]: c.filter.type === 'select' ? [] : '' })); setEdit(c.id); setMenu(false); }}
                  style={{ display: 'block', width: '100%', textAlign: 'left', fontSize: 12.5, padding: '5px 8px', background: 'transparent', border: 'none', cursor: 'pointer', borderRadius: 6 }}>
                  {c.filterLabel || c.label}
                </button>
              ))}
            </div>
          )}
        </span>
      )}
    </div>
  );
}

function SprachBadge({ b }) {
  return (
    <span title={sprachTooltip(b)} style={{ flexShrink: 0, fontSize: 10, fontWeight: 700, background: '#e0f2fe', color: '#075985', border: '1px solid #bae6fd', borderRadius: 4, padding: '0 5px', lineHeight: '15px', cursor: 'help' }}>
      {spracheVon(b).toUpperCase()}
    </span>
  );
}

/* ══════════════════════ Liste ══════════════════════ */
export function BewerberListe({ job, bewerbungen, kunde, primary, modus = 'kunde', ampelFilter, onAmpelFilter, akteBewId, onAkte, onPatch, onFeedback, onKommentar, onSpalte, onVorqual, onStandardVorqual, onAnruf, onGesellenwerk, onGesellenwerkOptin, gwMailReady = false, onReload, onSpaltenSpeichern, nutzerId, kundenSpalten, onKundenStandard }) {
  const [filter, setFilter] = useState('alle');
  const [fbFilter, setFbFilter] = useState('alle');
  const [sprachFilter, setSprachFilter] = useState('alle');
  // Fremdsprachige Bewerbungen: Standard ist die deutsche Fassung; intern umschaltbar.
  const [zeigeOriginal, setZeigeOriginal] = useState(false);
  // Abgelehnte (Ungeeignet/Absage/Absage nach VG): im Portal standardmäßig aus,
  // intern standardmäßig an (Gesellenwerk-Vormerkungen sollen sichtbar bleiben).
  const [zeigeAbgelehnte, setZeigeAbgelehnte] = useState(modus === 'intern');
  const [spaltenPanel, setSpaltenPanel] = useState(false);
  const [gwDialogBewId, setGwDialogBewId] = useState(null);
  const [akteFocus, setAkteFocus] = useState(null);  // 'anhaenge' → Akte beim Öffnen zu den Unterlagen scrollen
  // Filter-Chips nach abgeleitetem Bearbeitungsstatus (gleiche Ableitung wie die Spalte).
  // Beide Chip-Reihen sind kombinierbar (UND). Der Chip „Abgelehnt" zeigt Abgelehnte
  // auch dann, wenn der Schalter aus ist — sonst wäre die Auswahl immer leer.
  const abgelehntSichtbar = zeigeAbgelehnte || fbFilter === 'abgelehnt';
  let gefiltert = filter === 'alle' ? bewerbungen : bewerbungen.filter(b => bearbeitungStatus(b).key === filter);
  if (fbFilter !== 'alle') gefiltert = gefiltert.filter(b => feedbackChipOf(b) === fbFilter);
  if (!abgelehntSichtbar) gefiltert = gefiltert.filter(b => !istAbgelehnt(b));
  if (ampelFilter) gefiltert = gefiltert.filter(b => ampelOf(b.notiz) === ampelFilter);
  // Sprach-Chip nur, wenn die Stelle Bewerbungen aus mehr als einer Sprache hat.
  const sprachen = [...new Set(bewerbungen.map(spracheVon))].sort((a, b) => (a === 'de' ? -1 : b === 'de' ? 1 : a.localeCompare(b)));
  if (sprachen.length > 1 && sprachFilter !== 'alle') gefiltert = gefiltert.filter(b => spracheVon(b) === sprachFilter);
  const gibtUebersetzung = bewerbungen.some(hatUebersetzung);
  const antwortenVon = b => anzeigeAntworten(b, zeigeOriginal);
  // Akte hängt an der ID, nie an der Position. Fehlt die Bewerbung kurzzeitig in den
  // Daten (z. B. während eines Neuladens), bleibt der zuletzt bekannte Stand offen.
  const akteLetzte = useRef(null);
  const akteAktuell = akteBewId ? (bewerbungen.find(b => b.id === akteBewId) || null) : null;
  if (akteAktuell) akteLetzte.current = akteAktuell;
  const akte = akteAktuell || (akteBewId && akteLetzte.current?.id === akteBewId ? akteLetzte.current : null);
  const kriterienDa = hatKriterien(job.kriterien_struktur);
  const intern = modus === 'intern';
  const vorqualFelder = Array.isArray(job.vorqualifizierung_felder) ? job.vorqualifizierung_felder.filter(f => f && f.name) : [];
  // Standard-Vorqualifizierung (global, für jede Stelle) — vor den stellenspez. Feldern.
  const standardFelder = Array.isArray(job.standard_vorqual_felder) ? job.standard_vorqual_felder.filter(f => f && f.name) : [];

  // Dubletten an dieser Stelle: gleiche Person (E-Mail ODER Telefon) — keine Zusammenführung.
  // Jede Bewerbung kennt ihre Personengruppe; gezählt werden eindeutige Personen.
  const gruppeVon = new Map();
  for (const g of personenGruppen(bewerbungen)) for (const r of g) gruppeVon.set(r.id, g);
  const dubletten = b => gruppeVon.get(b.id) || [b];
  const personenGesamt = new Set([...gruppeVon.values()]).size || bewerbungen.length;
  // Zähler oben ohne Abgelehnte: eine Person zählt als abgelehnt, wenn ALLE ihre
  // Eingänge abgelehnt sind (sonst ist sie noch offen).
  const offeneEingaenge = bewerbungen.filter(b => !istAbgelehnt(b));
  const abgelehntEingaenge = bewerbungen.length - offeneEingaenge.length;
  const personenOffen = new Set(offeneEingaenge.map(b => gruppeVon.get(b.id) || b)).size;
  const personenAbgelehnt = Math.max(0, personenGesamt - personenOffen);

  // Volle Arbeitsliste: Funnel-Antworten (alle Fragen) + kundensichtbare Custom-Spalten + E-Mail/Telefon.
  const frageSpalten = [];
  for (const b of bewerbungen) for (const a of antwortenVon(b)) {
    const f = (a?.frage_text || '').trim();
    if (f && !frageSpalten.includes(f)) frageSpalten.push(f);
  }
  const antwortFor = (b, frage) => antwortenVon(b).find(a => (a?.frage_text || '').trim() === frage)?.antwort || '';
  // Standort: kommt aus der Funnel-Frage „Für welchen Standort …" → eigene Spalte
  // direkt nach „Eingang" (nicht doppelt bei den Funnel-Antworten).
  const standortFrage = frageSpalten.find(f => STANDORT_RE.test(f)) || null;
  const funnelFragen = frageSpalten.filter(f => f !== standortFrage);
  const standortVon = b => standortFrage ? String(antwortFor(b, standortFrage) || '').trim() : '';
  const standortAnzahl = Math.max(
    new Set(bewerbungen.map(standortVon).filter(Boolean)).size,
    String(job.region || '').split(/\s*(?:[,;/|+]|\bund\b|&)\s*/i).filter(x => x.trim()).length,
  );
  const customSpalten = Array.isArray(job.bewerber_spalten) ? job.bewerber_spalten : [];

  const stop = e => e.stopPropagation();
  const inlineSel = { fontSize: 12, padding: '3px 6px', border: '1px solid #e0e0dd', borderRadius: 6, background: '#fff', maxWidth: 160 };
  async function saveFeedback(bewId, patch) { try { await onFeedback?.(bewId, patch); await onReload?.(); } catch (e) { alert(e.message); } }
  async function savePatch(bewId, patch) { try { await onPatch?.(bewId, patch); await onReload?.(); } catch (e) { alert(e.message); } }
  async function saveSpalte(bewId, spalteId, wert) { try { await onSpalte?.(bewId, spalteId, wert); await onReload?.(); } catch (e) { alert(e.message); } }
  async function saveVorqual(bewId, feld, wert) { try { await onVorqual?.(bewId, feld, wert); await onReload?.(); } catch (e) { alert(e.message); } }
  async function saveStandard(bewId, feld, wert) { try { await onStandardVorqual?.(bewId, feld, wert); await onReload?.(); } catch (e) { alert(e.message); } }
  async function saveAnruf(bewId, payload) { try { await onAnruf?.(bewId, payload); await onReload?.(); } catch (e) { alert(e.message); } }
  async function saveGesellenwerk(bewId, body) { await onGesellenwerk?.(bewId, body); await onReload?.(); }
  // Effektiver Vorqual-Wert: gemeinsamer Store gewinnt (Punkt 3 — Kunde+intern
  // schreiben jetzt dieselben Felder), alte reine Kundenwerte als Fallback.
  const vorqualWert = (b, name) => (b.vorqualifizierung_werte?.[name] ?? b.feedback?.vorqual_werte_kunde?.[name] ?? '');

  /* ── Spaltenmodell: EINE Quelle für Reihenfolge (Punkt 2), Render, Sortierung
        (Punkt 4) und Filter (Punkt 5). Reihenfolge: Name · Eingang · Bearbeitung ·
        [Anruf] · [Ampel] · Kriterien · Feedback · [Arbeits-Spalten] · Funnel ·
        Standard-Vorqual · stellenspez. Vorqual · Custom · E-Mail · Telefon · [Notiz] · [GW]. ── */
  const nameCol = { id: 'name', label: 'Name', sortType: 'text', sortVal: b => (b.name || '').toLowerCase() };

  function feedbackCell(b) {
    const fbSel = feedbackStatusOf(b); const fb = b.feedback?.status || '';
    return onFeedback ? (
      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
        <select value={fbSel} title={FEEDBACK_HINWEIS} onChange={e => saveFeedback(b.id, { status: e.target.value })} style={inlineSel}>
          {FEEDBACK_OPTIONS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
        {fbSel === 'vorstellungsgespraech' && (
          <input type="date" value={(b.feedback?.vorstellungsgespraech_am || '').slice(0, 10)} title="VG-Termin"
            onChange={e => saveFeedback(b.id, { vorstellungsgespraech_am: e.target.value || null })} style={{ ...inlineSel, maxWidth: 130 }} />
        )}
      </div>
    ) : (fb ? <span style={{ fontSize: 11, fontWeight: 700, color: FEEDBACK_COLOR[fbSel] || '#5a5955' }}>{FEEDBACK_LABEL[fbSel] || fbSel}</span> : <span style={{ color: '#9a9994' }}>—</span>);
  }
  function vorqualCell(b, f, opts) {
    const v = vorqualWert(b, f.name); const editable = !!onVorqual;
    if (!editable) return v || <span style={{ color: '#9a9994' }}>—</span>;
    return opts
      ? <select value={v} onChange={e => saveVorqual(b.id, f.name, e.target.value)} style={inlineSel}><option value="">—</option>{opts.map(o => <option key={o} value={o}>{o}</option>)}</select>
      : f.typ === 'datum'
        ? <input type="date" value={(v || '').slice(0, 10)} onChange={e => saveVorqual(b.id, f.name, e.target.value)} style={inlineSel} />
        : <input defaultValue={v} onBlur={e => e.target.value !== v && saveVorqual(b.id, f.name, e.target.value)} style={inlineSel} />;
  }
  function customCell(b, sp) {
    const v = (b.spalten_werte || {})[sp.id] ?? '';
    if (!onSpalte) return v || '—';
    return sp.typ === 'dropdown' && Array.isArray(sp.optionen)
      ? <select value={v} onChange={e => saveSpalte(b.id, sp.id, e.target.value)} style={inlineSel}><option value="">—</option>{sp.optionen.map(o => <option key={o} value={o}>{o}</option>)}</select>
      : sp.typ === 'datum'
        ? <input type="date" value={(v || '').slice(0, 10)} onChange={e => saveSpalte(b.id, sp.id, e.target.value)} style={inlineSel} />
        : <input defaultValue={v} onBlur={e => e.target.value !== v && saveSpalte(b.id, sp.id, e.target.value)} style={inlineSel} />;
  }
  function gwCell(b) {
    return (
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        {b.gesellenwerk && <GwBadge gw={b.gesellenwerk} />}
        <button onClick={() => setGwDialogBewId(b.id)} title="Für Gesellenwerk vormerken"
          style={{ fontSize: 11, fontWeight: 700, padding: '3px 8px', borderRadius: 6, border: '1px solid #e0e0dd', background: '#fff', cursor: 'pointer', whiteSpace: 'nowrap' }}>
          {b.gesellenwerk ? 'Bearbeiten' : '+ Vormerken'}
        </button>
      </div>
    );
  }
  function nameInner(b) {
    const amp = ampelOf(b.notiz);
    const dubs = dubletten(b);
    const dubTitle = dubs.length > 1 ? `${dubs.length}× dieselbe Person (gleiche E-Mail/Telefon) · frühere Eingänge: ${fruehereEingaengeText(dubs.filter(x => x.id !== b.id))}` : '';
    const neuerKomm = (b.kommentare || []).some(k => k.autor_typ === 'kunde' && (!b.notiz?.updated_at || k.created_at > b.notiz.updated_at));
    return (
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <span style={{ position: 'relative', flexShrink: 0 }}>
          <span style={{ width: 28, height: 28, borderRadius: '50%', background: '#eef0f4', color: '#44474d', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{initialen(b.name)}</span>
          <span style={{ position: 'absolute', bottom: -1, right: -1, width: 9, height: 9, borderRadius: '50%', background: AMPEL_FARBE[amp], border: '2px solid #fff' }} />
        </span>
        <span style={{ fontWeight: 600, color: '#1b3f80', textDecoration: 'underline' }}>{b.name || '—'}</span>
        {istFremdsprachig(b) && <SprachBadge b={b} />}
        {dubs.length > 1 && <span title={dubTitle} style={{ flexShrink: 0, fontSize: 10, fontWeight: 700, background: '#fef3c7', color: '#92400e', borderRadius: 100, padding: '1px 6px', cursor: 'help' }}>{dubs.length}×</span>}
        {neuerKomm && <span title="Neuer Kommentar vom Kunden" style={{ flexShrink: 0 }}>💬</span>}
        {intern && b.gesellenwerk && <GwBadge gw={b.gesellenwerk} compact />}
      </div>
    );
  }

  // Neue Standardreihenfolge: Name · Eingang · Standort · Bearbeitung · [Anruf · Ampel] ·
  // Feedback · Kriterien · [Arbeits-Spalten] · Funnel · Vorqual · eigene Spalten ·
  // E-Mail · Telefon · [Notiz · GW] · Unterlagen (zuletzt).
  // leerVal(b): Wert für „bei allen Bewerbern leer → standardmäßig aus". Spalten ohne
  // leerVal (Status, Eingaben der internen Arbeitsliste) werden nie automatisch versteckt.
  // Intern bleiben Eingabe-Spalten (Vorqual, eigene) sichtbar, auch wenn noch leer.
  const anzahlUnterlagen = b => (Array.isArray(b.anhaenge) ? b.anhaenge.filter(a => a?.url || a?.download_url).length : 0);
  const columns = [];
  columns.push({ id: 'eingang', label: 'Eingang', gruppe: 'standard', sortType: 'date', sortVal: b => new Date(b.created_at).getTime(), cell: b => new Date(b.created_at).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) });
  if (standortFrage) columns.push({ id: 'standort', label: 'Standort', gruppe: 'standard', title: standortFrage, filterLabel: 'Standort', sortType: 'text', sortVal: b => standortVon(b).toLowerCase(), filter: { type: 'select', val: standortVon }, leerVal: standortVon, standardAus: standortAnzahl <= 1, hinweis: standortAnzahl <= 1 ? 'nur ein Standort' : null, cell: b => standortVon(b) || <span style={{ color: '#9a9994' }}>—</span> });
  columns.push({ id: 'bearbeitung', label: 'Bearbeitung', gruppe: 'standard', title: 'Automatisch aus dem Verlauf abgeleitet.', sortType: 'num', sortVal: b => BEARBEITUNG.findIndex(x => x.key === bearbeitungStatus(b).key), cell: b => { const bst = bearbeitungStatus(b); return <span style={{ fontSize: 11, fontWeight: 700, color: BEARB_BY_KEY[bst.key].color }}>{bearbeitungLabel(b)}</span>; } });
  if (intern) columns.push({ id: 'anruf', label: 'Anruf', gruppe: 'intern', cls: 'bl-inline-extra', stop: true, sortType: 'date', sortVal: b => { const av = (Array.isArray(b.notiz?.anrufversuche) ? b.notiz.anrufversuche : []).filter(a => a?.datum || a?.ts); const l = av.sort((x, y) => new Date(y.ts || y.datum) - new Date(x.ts || x.datum))[0]; return l ? new Date(l.ts || l.datum).getTime() : null; }, cell: b => <AnrufCell bewerbung={b} primary={primary} onLog={p => saveAnruf(b.id, p)} canLog={typeof onAnruf === 'function'} /> });
  if (intern) columns.push({ id: 'ampel', label: 'Ampel', gruppe: 'intern', stop: true, sortType: 'num', sortVal: b => AMPEL_ORDER[ampelOf(b.notiz)], filter: { type: 'select', val: b => AMPELN.find(a => a.key === ampelOf(b.notiz))?.label || '' }, cell: b => <select value={ampelOf(b.notiz)} onChange={e => savePatch(b.id, { ampel: e.target.value === 'offen' ? null : e.target.value })} style={inlineSel}>{AMPELN.map(a => <option key={a.key} value={a.key}>{a.label}</option>)}</select> });
  columns.push({ id: 'feedback', label: 'Feedback', gruppe: 'standard', stop: true, sortType: 'num', sortVal: b => FEEDBACK_OPTIONS.findIndex(o => o.key === feedbackStatusOf(b)), filter: { type: 'select', val: b => FEEDBACK_LABEL[feedbackStatusOf(b)] || '' }, cell: feedbackCell });
  columns.push({ id: 'kriterien', label: 'Kriterien', gruppe: 'standard', sortType: 'num', sortVal: b => Object.values(b.notiz?.kriterien_check || {}).filter(v => v === true).length, leerVal: () => (kriterienDa ? 'x' : ''), tdStyle: { color: kriterienDa ? undefined : '#9a9994' }, cell: b => trefferText(job.kriterien_struktur, b.notiz?.kriterien_check) });
  if (intern) columns.push({ id: 'vgtermin', label: 'VG-Termin', gruppe: 'intern', cls: 'bl-inline-extra', stop: true, sortType: 'date', sortVal: b => b.notiz?.vg_vereinbart_am ? new Date(b.notiz.vg_vereinbart_am).getTime() : null, cell: b => <input type="date" value={(b.notiz?.vg_vereinbart_am || '').slice(0, 10)} title="VG-Termin" onChange={e => savePatch(b.id, { vg_vereinbart_am: e.target.value || null })} style={{ ...inlineSel, maxWidth: 130 }} /> });
  if (intern) columns.push({ id: 'kundekontaktiert', label: 'Kunde kontaktiert', gruppe: 'intern', cls: 'bl-inline-extra', stop: true, sortType: 'num', sortVal: b => b.notiz?.kunde_kontaktiert ? 1 : 0, thStyle: { textAlign: 'center' }, tdStyle: { textAlign: 'center' }, cell: b => <input type="checkbox" checked={!!b.notiz?.kunde_kontaktiert} title="Dem Kunden vorgestellt" onChange={e => savePatch(b.id, { kunde_kontaktiert: e.target.checked ? new Date().toISOString().slice(0, 10) : '' })} /> });
  if (intern) columns.push({ id: 'naechsteaktion', label: 'Nächste Aktion', gruppe: 'intern', cls: 'bl-inline-extra', stop: true, sortType: 'text', sortVal: b => (b.notiz?.naechste_aktion || '').toLowerCase(), cell: b => <input defaultValue={b.notiz?.naechste_aktion || ''} placeholder="…" onBlur={e => (e.target.value || '') !== (b.notiz?.naechste_aktion || '') && savePatch(b.id, { naechste_aktion: e.target.value || null })} style={{ ...inlineSel, maxWidth: 150 }} /> });
  for (const f of funnelFragen) {
    const lab = frageTitel(f);
    columns.push({ id: `fr-${f}`, label: lab, umbruch: true, gruppe: 'funnel', title: lab === f ? f : `${lab}\n(${f})`, filterLabel: lab, sortType: 'text', sortVal: b => antwortFor(b, f).toLowerCase(), filter: { type: 'select', val: b => antwortFor(b, f) }, leerVal: b => antwortFor(b, f), standardAus: WENIG_WERT_RE.test(lab) || WENIG_WERT_RE.test(f), hinweis: (WENIG_WERT_RE.test(lab) || WENIG_WERT_RE.test(f)) ? 'standardmäßig aus' : null, tdStyle: b => ({ color: antwortFor(b, f) ? undefined : '#9a9994' }), cell: b => antwortFor(b, f) || '—' });
  }
  for (const f of standardFelder) {
    columns.push({ id: `std-${f.id}`, label: f.name, umbruch: true, gruppe: 'vorqual', group: 'vorqual', stop: true, title: `${f.name} · Vorqualifizierung${f.notiz_feld ? ' (gespiegelt)' : ''}`, sortType: f.typ === 'zahl' ? 'num' : 'text', sortVal: b => { const v = standardWert(b, f); return f.typ === 'zahl' ? (v === '' || v == null ? null : Number(v)) : String(v || '').toLowerCase(); }, filter: filterForFeld(f, b => standardWert(b, f)), leerVal: intern ? undefined : b => standardWert(b, f), leerValKunde: b => standardWert(b, f), cell: b => <StandardVorqualCell feld={f} value={standardWert(b, f)} editable={typeof onStandardVorqual === 'function'} inlineSel={inlineSel} onSave={w => saveStandard(b.id, f, w)} /> });
  }
  for (const f of vorqualFelder) {
    const opts = f.typ === 'ja_nein' ? ['Ja', 'Nein'] : (Array.isArray(f.optionen) ? f.optionen : null);
    columns.push({ id: `vq-${f.name}`, label: f.name, umbruch: true, gruppe: 'vorqual', group: 'vorqual', stop: true, title: `${f.name} · Vorqualifizierung`, sortType: 'text', sortVal: b => String(vorqualWert(b, f.name) || '').toLowerCase(), filter: opts ? { type: 'select', val: b => vorqualWert(b, f.name) } : (f.typ === 'datum' ? undefined : { type: 'text', val: b => vorqualWert(b, f.name) }), leerVal: intern ? undefined : b => vorqualWert(b, f.name), leerValKunde: b => vorqualWert(b, f.name), cell: b => vorqualCell(b, f, opts) });
  }
  for (const sp of customSpalten) {
    columns.push({ id: `cs-${sp.id}`, label: sp.name, umbruch: true, gruppe: 'eigene', stop: !!onSpalte, sortType: 'text', sortVal: b => String((b.spalten_werte || {})[sp.id] || '').toLowerCase(), filter: { type: (sp.typ === 'dropdown' && Array.isArray(sp.optionen)) ? 'select' : 'text', val: b => (b.spalten_werte || {})[sp.id] || '' }, leerVal: intern ? undefined : b => (b.spalten_werte || {})[sp.id], leerValKunde: b => (b.spalten_werte || {})[sp.id], cell: b => customCell(b, sp) });
  }
  columns.push({ id: 'email', label: 'E-Mail', gruppe: 'standard', stop: true, sortType: 'text', sortVal: b => (b.email || '').toLowerCase(), leerVal: b => b.email, cell: b => b.email ? <a href={`mailto:${b.email}`}>{b.email}</a> : '—' });
  columns.push({ id: 'telefon', label: 'Telefon', gruppe: 'standard', stop: true, sortType: 'text', sortVal: b => (b.telefon || '').toLowerCase(), leerVal: b => b.telefon, cell: b => b.telefon ? <a href={`tel:${b.telefon}`}>{b.telefon}</a> : '—' });
  if (intern) columns.push({ id: 'notiz', label: 'Notiz', gruppe: 'intern', stop: true, sortType: 'text', sortVal: b => (b.notiz?.notizen || '').toLowerCase(), cell: b => <input defaultValue={b.notiz?.notizen || ''} placeholder="Notiz…" onBlur={e => (e.target.value || '') !== (b.notiz?.notizen || '') && savePatch(b.id, { notizen: e.target.value || null })} style={{ ...inlineSel, maxWidth: 180 }} /> });
  if (intern && onGesellenwerk) columns.push({ id: 'gesellenwerk', label: 'Gesellenwerk', gruppe: 'intern', stop: true, sortable: false, cell: gwCell });
  // Unterlagen (Lebenslauf etc.) zuletzt — 📎 + Anzahl, Klick öffnet die Akte bei den Anhängen.
  columns.push({ id: 'unterlagen', label: 'Unterlagen', gruppe: 'standard', stop: true, sortType: 'num', sortVal: anzahlUnterlagen, leerVal: anzahlUnterlagen, thStyle: { textAlign: 'center' }, tdStyle: { textAlign: 'center' }, cell: b => {
    const anz = anzahlUnterlagen(b);
    if (!anz) return <span style={{ color: '#cfcdc7' }}>—</span>;
    return <button type="button" title="Unterlagen in der Akte öffnen" onClick={() => { onAkte?.(b.id); setAkteFocus('anhaenge'); }} style={{ background: 'none', border: 0, cursor: 'pointer', fontSize: 13, color: primary, fontWeight: 700, fontFamily: 'inherit' }}>📎 {anz}</button>;
  } });
  for (const c of columns) {
    c.leer = typeof c.leerVal === 'function' && bewerbungen.length > 0 && bewerbungen.every(b => istLeerWert(c.leerVal(b)));
    // Leer-Regel, wie das Portal sie anwendet (dort gilt sie auch für Vorqual-/eigene Spalten).
    const lk = c.leerValKunde || c.leerVal;
    c.leerKunde = typeof lk === 'function' && bewerbungen.length > 0 && bewerbungen.every(b => istLeerWert(lk(b)));
  }

  /* ── Spaltenansicht: Kunde = job.portal_spalten ?? kunde.portal_spalten (DB);
        intern = eigener Satz je Nutzer + Stelle (localStorage), unabhängig vom Kunden. ── */
  const internSchluessel = `bl-spalten-intern-${nutzerId || 'ich'}-${job.id || 'x'}`;
  const [internAnsicht, setInternAnsicht] = useState(() => { try { return JSON.parse(localStorage.getItem(internSchluessel) || 'null'); } catch { return null; } });
  // „Wie der Kunde" (nur intern): Kunden-Konfiguration (Stelle → Kunde → Standard) schreibgeschützt
  // anzeigen. Spalten, die es im Portal nicht gibt (interne Arbeits-Spalten, intern-eigene
  // Spalten, nicht kundensichtbare Vorqual-Felder), fallen dabei weg.
  const [wieKunde, setWieKunde] = useState(false);
  const kundeIds = new Set(kundenSpalten?.ids || []);
  const gibtEsBeimKunden = c => c.gruppe !== 'intern' && c.gruppe !== 'eigene' && (c.gruppe !== 'vorqual' || kundeIds.has(c.id));
  const kundenModus = intern && !!kundenSpalten && wieKunde;
  const kundenQuelle = kundenSpalten?.stelle ? 'stelle' : (kundenSpalten?.kunde ? 'kunde' : 'standard');
  const basisSpalten = kundenModus ? columns.filter(gibtEsBeimKunden).map(c => ({ ...c, leer: c.leerKunde })) : columns;
  const ansichtQuelle = intern ? (internAnsicht ? 'eigene' : null) : (job.portal_spalten ? 'stelle' : (kunde?.portal_spalten ? 'kunde' : null));
  const ansicht = kundenModus
    ? (kundenSpalten.stelle || kundenSpalten.kunde || null)
    : intern ? internAnsicht : (job.portal_spalten || kunde?.portal_spalten || null);
  const angewandt = wendeAnsichtAn(basisSpalten, ansicht);
  const sichtbareSpalten = angewandt.filter(x => x.sichtbar).map(x => x.col);
  // Scroll-Hinweise: Schatten rechts, solange es weitergeht; Schatten an der
  // Name-Spalte, sobald nach rechts gescrollt wurde.
  const scrollRef = useRef(null);
  const [scrollLage, setScrollLage] = useState({ links: false, rechts: false });
  const misstScroll = () => {
    const el = scrollRef.current; if (!el) return;
    const links = el.scrollLeft > 2;
    const rechts = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setScrollLage(p => (p.links === links && p.rechts === rechts) ? p : { links, rechts });
  };
  useEffect(() => {
    misstScroll();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(misstScroll);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  });  // eslint-disable-line react-hooks/exhaustive-deps
  async function speichereAnsicht(neu, ebene) {
    if (intern) {
      try { if (neu) localStorage.setItem(internSchluessel, JSON.stringify(neu)); else localStorage.removeItem(internSchluessel); } catch { /* ignore */ }
      setInternAnsicht(neu);
      return;
    }
    await onSpaltenSpeichern?.(ebene, neu);
    await onReload?.();
  }

  const colById = {}; for (const c of [nameCol, ...columns]) colById[c.id] = c;
  const filterableCols = columns.filter(c => c.filter);

  // Sortierung + Spaltenfilter je Liste gemerkt (localStorage, Schlüssel = Stelle+Modus).
  const viewKey = `bl-view-${job.id || 'x'}-${modus}`;
  const [sort, setSort] = useState(() => { try { return JSON.parse(localStorage.getItem(viewKey) || '{}').sort || null; } catch { return null; } });
  const [colFilters, setColFilters] = useState(() => { try { return JSON.parse(localStorage.getItem(viewKey) || '{}').filters || {}; } catch { return {}; } });
  useEffect(() => { try { localStorage.setItem(viewKey, JSON.stringify({ sort, filters: colFilters })); } catch { /* ignore */ } }, [viewKey, sort, colFilters]);
  const toggleSort = (key) => setSort(s => (!s || s.key !== key) ? { key, dir: 'asc' } : s.dir === 'asc' ? { key, dir: 'desc' } : null);

  function passesColFilters(b) {
    for (const id of Object.keys(colFilters)) {
      const c = colById[id]; if (!c?.filter) continue;
      const fv = colFilters[id];
      const rv = String(c.filter.val(b) ?? '').trim();
      if (c.filter.type === 'select') { if (Array.isArray(fv) && fv.length && !fv.includes(rv)) return false; }
      else if (c.filter.type === 'text') { if (fv && !rv.toLowerCase().includes(String(fv).toLowerCase())) return false; }
      else if (c.filter.type === 'plz') { if (fv && !rv.startsWith(String(fv))) return false; }
    }
    return true;
  }
  const sichtbar = gefiltert.filter(passesColFilters);
  const sortCol = sort ? colById[sort.key] : null;
  const sortiert = sortCol ? [...sichtbar].sort(makeComparator(sortCol, sort.dir)) : sichtbar;
  const aktiveFilter = filter !== 'alle' || fbFilter !== 'alle' || !!ampelFilter || Object.keys(colFilters).length > 0;

  // Gruppen-Kopfzeile (dezente Überschrift „Vorqualifizierung") über den Vorqual-Spalten.
  const hasGroup = sichtbareSpalten.some(c => c.group);
  const headerTop = hasGroup ? 26 : 0;
  const groupSegments = [];
  for (const col of sichtbareSpalten) {
    const g = col.group || null; const cls = col.cls || '';
    const last = groupSegments[groupSegments.length - 1];
    if (last && last.group === g && last.cls === cls) last.span++;
    else groupSegments.push({ key: col.id, group: g, span: 1, cls });
  }

  return (
    <div style={{ background: '#fff', borderRadius: 14, padding: 18, boxShadow: '0 1px 3px rgba(0,0,0,0.05)', minWidth: 0 }}>
      {/* Mobil (<900px) klappen die reinen Arbeits-Spalten (Anruf, VG-Termin, Kunde kontaktiert,
          Nächste Aktion) weg — alle sind in der Akte (Drawer) erreichbar. */}
      <style>{`@media (max-width:900px){.bl-inline-extra{display:none}}
        .bl-scroll{overflow:auto;scrollbar-gutter:stable}
        .bl-scroll::-webkit-scrollbar{height:12px;width:12px}
        .bl-scroll::-webkit-scrollbar-track{background:#f1f1ee}
        .bl-scroll::-webkit-scrollbar-thumb{background:#bdbbb5;border-radius:8px;border:2px solid #f1f1ee}
        .bl-scroll::-webkit-scrollbar-thumb:hover{background:#8f8d87}
        .bl-scroll::-webkit-scrollbar-corner{background:#f1f1ee}
        @supports not selector(::-webkit-scrollbar){.bl-scroll{scrollbar-width:auto;scrollbar-color:#bdbbb5 #f1f1ee}}`}</style>
      <h2 style={{ margin: '0 0 12px', fontSize: 18, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span>👥 {intern ? 'Bewerbungen' : `${t(kunde, 'Deine', 'Ihre')} Bewerbungen`} ({personenOffen}{personenOffen !== offeneEingaenge.length && <span style={{ fontSize: 13, fontWeight: 400, color: '#9a9994' }}> · {offeneEingaenge.length} Eingänge</span>})</span>
        {personenAbgelehnt > 0 && (
          <span title="Bewerber mit Feedback Ungeeignet, Absage oder Absage nach Vorstellung" style={{ fontSize: 13, fontWeight: 400, color: '#9a9994' }}>+{personenAbgelehnt} abgelehnt</span>
        )}
        {kundenModus && (
          <span title={`Spalten so, wie ${kundenSpalten.firmenname || 'der Kunde'} sie im Portal sieht (schreibgeschützt). Interne Arbeits-Spalten sind ausgeblendet.`}
            style={{ fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 100, background: '#fef3c7', color: '#92400e', border: '1px solid #fcd34d', letterSpacing: 0.2 }}>
            👁 Kundenansicht · {kundenQuelle === 'stelle' ? 'Auswahl dieser Stelle' : kundenQuelle === 'kunde' ? 'Kunden-Standard' : 'Standard'}
          </span>
        )}
      </h2>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {['alle', ...BEARBEITUNG.map(o => o.key)].map(f => {
          const aktiv = filter === f;
          return (
            <button key={f} onClick={() => setFilter(f)} style={{
              fontSize: 12, padding: '4px 11px', borderRadius: 100, cursor: 'pointer',
              border: aktiv ? `1.5px solid ${primary}` : '1px solid #ececea',
              background: aktiv ? primary : '#fff', color: aktiv ? '#fff' : '#0a0a0a', fontWeight: aktiv ? 700 : 500,
            }}>{f === 'alle' ? 'Alle' : BEARB_BY_KEY[f].label}</button>
          );
        })}
        {ampelFilter && (
          <button onClick={() => onAmpelFilter?.(null)} style={{ fontSize: 12, padding: '4px 11px', borderRadius: 100, cursor: 'pointer', border: '1px solid #ececea', background: '#fafaf8' }}>
            Ampel: {AMPELN.find(a => a.key === ampelFilter)?.label} ×
          </button>
        )}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: '#9a9994', textTransform: 'uppercase', letterSpacing: 0.3, marginRight: 2 }}>{intern ? 'Kundenfeedback' : 'Mein Feedback'}</span>
        {['alle', ...FEEDBACK_CHIPS.map(o => o.key)].map(f => {
          const aktiv = fbFilter === f;
          const anz = f === 'alle' ? null : bewerbungen.filter(b => feedbackChipOf(b) === f).length;
          return (
            <button key={f} onClick={() => setFbFilter(f)} style={{
              fontSize: 12, padding: '4px 11px', borderRadius: 100, cursor: 'pointer',
              border: aktiv ? `1.5px solid ${primary}` : '1px solid #ececea',
              background: aktiv ? primary : '#fff', color: aktiv ? '#fff' : '#0a0a0a', fontWeight: aktiv ? 700 : 500,
            }}>{f === 'alle' ? 'Alle' : FEEDBACK_CHIPS.find(o => o.key === f).label}{anz != null && <span style={{ opacity: 0.7, fontWeight: 400 }}> {anz}</span>}</button>
          );
        })}
        {sprachen.length > 1 && (
          <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', marginLeft: 8 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: '#9a9994', textTransform: 'uppercase', letterSpacing: 0.3, marginRight: 2 }}>Sprache</span>
            {['alle', ...sprachen].map(sp => {
              const aktiv = sprachFilter === sp;
              const anz = sp === 'alle' ? null : bewerbungen.filter(b => spracheVon(b) === sp).length;
              return (
                <button key={sp} onClick={() => setSprachFilter(sp)} title={sp === 'alle' ? undefined : SPRACH_LABEL[sp] || sp} style={{
                  fontSize: 12, padding: '4px 11px', borderRadius: 100, cursor: 'pointer',
                  border: aktiv ? `1.5px solid ${primary}` : '1px solid #ececea',
                  background: aktiv ? primary : '#fff', color: aktiv ? '#fff' : '#0a0a0a', fontWeight: aktiv ? 700 : 500,
                }}>{sp === 'alle' ? 'Alle' : sp.toUpperCase()}{anz != null && <span style={{ opacity: 0.7, fontWeight: 400 }}> {anz}</span>}</button>
              );
            })}
          </span>
        )}
        {intern && gibtUebersetzung && (
          <button type="button" role="switch" aria-checked={zeigeOriginal} onClick={() => setZeigeOriginal(v => !v)}
            title={zeigeOriginal ? 'Deutsche Fassung anzeigen' : 'Antworten fremdsprachiger Bewerbungen im Original anzeigen'}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '4px 11px', borderRadius: 100, border: zeigeOriginal ? `1.5px solid ${primary}` : '1px solid #ececea', background: zeigeOriginal ? '#eef3ff' : '#fff', color: '#0a0a0a', cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap' }}>
            🌐 Original anzeigen
          </button>
        )}
        {abgelehntEingaenge > 0 && (
          <button type="button" role="switch" aria-checked={zeigeAbgelehnte} onClick={() => setZeigeAbgelehnte(v => !v)}
            title={zeigeAbgelehnte ? 'Abgelehnte ausblenden' : 'Abgelehnte grau hinterlegt einblenden'}
            style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '4px 11px', borderRadius: 100, border: '1px solid #ececea', background: zeigeAbgelehnte ? '#f3f3f1' : '#fff', color: '#0a0a0a', cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap' }}>
            <span aria-hidden="true" style={{ position: 'relative', width: 24, height: 14, borderRadius: 100, background: zeigeAbgelehnte ? '#6b7280' : '#cfcdc7', transition: 'background .15s' }}>
              <span style={{ position: 'absolute', top: 2, left: zeigeAbgelehnte ? 12 : 2, width: 10, height: 10, borderRadius: '50%', background: '#fff', transition: 'left .15s' }} />
            </span>
            Abgelehnte anzeigen ({abgelehntEingaenge})
          </button>
        )}
      </div>
      {bewerbungen.length > 0 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <FilterBar cols={filterableCols} bewerbungen={bewerbungen} filters={colFilters} setFilters={setColFilters} primary={primary} />
          </div>
          {intern && kundenSpalten && (
            <button type="button" role="switch" aria-checked={wieKunde} onClick={() => setWieKunde(v => !v)}
              title={wieKunde ? 'Zurück zur eigenen Spaltenauswahl' : 'Spalten so anzeigen, wie der Kunde sie im Portal sieht (schreibgeschützt)'}
              style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '4px 11px', borderRadius: 100, border: wieKunde ? '1.5px solid #d97706' : '1px solid #ececea', background: wieKunde ? '#fffbeb' : '#fff', color: '#0a0a0a', cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap', marginBottom: 10 }}>
              <span aria-hidden="true" style={{ position: 'relative', width: 24, height: 14, borderRadius: 100, background: wieKunde ? '#d97706' : '#cfcdc7', transition: 'background .15s' }}>
                <span style={{ position: 'absolute', top: 2, left: wieKunde ? 12 : 2, width: 10, height: 10, borderRadius: '50%', background: '#fff', transition: 'left .15s' }} />
              </span>
              Wie der Kunde
            </button>
          )}
          <button type="button" onClick={() => !kundenModus && setSpaltenPanel(true)} disabled={kundenModus}
            title={kundenModus ? 'Kundenansicht ist schreibgeschützt. „Wie der Kunde" ausschalten, um die eigene Auswahl zu ändern.' : 'Spalten ein-/ausblenden und sortieren'}
            style={{ flexShrink: 0, fontSize: 12, padding: '4px 11px', borderRadius: 100, border: '1px solid #ececea', background: (ansichtQuelle && !kundenModus) ? '#f3f6fb' : '#fff', color: kundenModus ? '#9a9994' : '#0a0a0a', cursor: kundenModus ? 'not-allowed' : 'pointer', fontWeight: 600, whiteSpace: 'nowrap', marginBottom: 10 }}>
            {kundenModus ? '🔒' : '☷'} Spalten <span style={{ fontWeight: 400, color: '#9a9994' }}>{sichtbareSpalten.length + 1}/{basisSpalten.length + 1}</span>
          </button>
        </div>
      )}
      {aktiveFilter && bewerbungen.length > 0 && (
        <div style={{ fontSize: 12, color: '#5a5955', marginBottom: 8 }}>
          <strong>{sortiert.length}</strong> von {bewerbungen.length}
        </div>
      )}
      {bewerbungen.length === 0 ? (
        <p style={{ color: '#9a9994' }}>Noch keine Bewerbungen eingegangen.</p>
      ) : sortiert.length === 0 ? (
        <p style={{ color: '#9a9994' }}>Keine Bewerbungen in dieser Ansicht.</p>
      ) : (
        <div style={{ position: 'relative' }}>
        <div ref={scrollRef} className="bl-scroll" onScroll={misstScroll}
          style={{ maxWidth: '100%', maxHeight: 'max(360px, calc(100vh - 230px))', border: '1px solid #f1f1ee', borderRadius: 10 }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 13, minWidth: '100%' }}>
            <thead>
              {hasGroup && (
                <tr>
                  <th style={{ ...thGroup, left: 0, zIndex: 4, background: '#fafaf8', ...(scrollLage.links ? schattenName : {}) }}></th>
                  {groupSegments.map(seg => (
                    <th key={seg.key} colSpan={seg.span} className={seg.cls || undefined}
                      style={{ ...thGroup, ...(seg.group === 'vorqual' ? { color: '#1b3f80' } : {}) }}>
                      {seg.group === 'vorqual' ? 'Vorqualifizierung' : ''}
                    </th>
                  ))}
                </tr>
              )}
              <tr>
                <th style={{ ...thName, top: headerTop, cursor: 'pointer', userSelect: 'none', ...(scrollLage.links ? schattenName : {}) }} onClick={() => toggleSort('name')}>
                  Name<span style={{ marginLeft: 4, fontSize: 9, color: sort?.key === 'name' ? '#1b3f80' : '#cfcdc7' }}>{sort?.key === 'name' ? (sort.dir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                </th>
                {sichtbareSpalten.map(col => <Th key={col.id} col={col} sort={sort} onSort={toggleSort} top={headerTop} />)}
              </tr>
            </thead>
            <tbody>
              {sortiert.map(b => { const grau = istAbgelehnt(b) ? { background: '#f1f1ef', color: '#6b6a66' } : null; return (
                <tr key={b.id} style={{ opacity: b.ko_kriterium ? 0.6 : 1 }} title={grau ? 'Abgelehnt' : undefined}>
                  <td style={{ ...tdName, cursor: 'pointer', ...grau, ...(scrollLage.links ? schattenName : {}) }} onClick={() => onAkte?.(b.id)} title="Akte öffnen">{nameInner(b)}</td>
                  {sichtbareSpalten.map(col => {
                    const ts = typeof col.tdStyle === 'function' ? col.tdStyle(b) : (col.tdStyle || null);
                    return (
                      <td key={col.id} className={col.cls || undefined} style={{ ...tdBase, ...grau, ...ts }} onClick={col.stop ? stop : undefined}>
                        {col.cell(b)}
                      </td>
                    );
                  })}
                </tr>
              ); })}
            </tbody>
          </table>
        </div>
          {scrollLage.rechts && (
            <div aria-hidden="true" style={{ position: 'absolute', top: 1, right: 13, bottom: 13, width: 28, pointerEvents: 'none', background: 'linear-gradient(to right, rgba(255,255,255,0), rgba(0,0,0,0.10))', borderRadius: '0 10px 0 0' }} />
          )}
        </div>
      )}
      {spaltenPanel && (
        <SpaltenPanel eintraege={angewandt} intern={intern} quelle={ansichtQuelle} primary={primary}
          onClose={() => setSpaltenPanel(false)} onSave={speichereAnsicht}
          gibtEsBeimKunden={gibtEsBeimKunden} firmenname={kundenSpalten?.firmenname}
          onFuerKunden={intern && kundenSpalten && onKundenStandard ? onKundenStandard : undefined} />
      )}
      {akte && <BewerberAkte bewerbung={akte} job={job} kunde={kunde} primary={primary} modus={modus}
        ausgeblendet={!sortiert.some(x => x.id === akte.id)}
        ausgeblendetGrund={istAbgelehnt(akte) && !abgelehntSichtbar ? 'abgelehnt' : 'filter'}
        onEinblenden={istAbgelehnt(akte) && !abgelehntSichtbar ? () => setZeigeAbgelehnte(true) : undefined}
        fruehere={dubletten(akte).filter(x => x.id !== akte.id)}
        focus={akteFocus} onFocusHandled={() => setAkteFocus(null)}
        onClose={() => { onAkte?.(null); setAkteFocus(null); }}
        onPatch={onPatch ? (patch) => onPatch(akte.id, patch) : undefined}
        onFeedback={onFeedback ? (patch) => onFeedback(akte.id, patch) : undefined}
        onKommentar={onKommentar ? (text) => onKommentar(akte.id, text) : undefined}
        onGesellenwerk={intern && onGesellenwerk ? () => setGwDialogBewId(akte.id) : undefined}
        onGesellenwerkOptin={intern && onGesellenwerkOptin ? () => onGesellenwerkOptin(akte.id) : undefined}
        gwMailReady={gwMailReady}
        onReload={onReload} />}
      {gwDialogBewId && onGesellenwerk && (
        <GwDialog bewerbung={bewerbungen.find(x => x.id === gwDialogBewId) || null}
          onClose={() => setGwDialogBewId(null)}
          onSubmit={(body) => saveGesellenwerk(gwDialogBewId, body)} />
      )}
    </div>
  );
}

/* ══════════════════════ Kandidatenakte (rechts einfahrender Drawer) ══════════════════════ */
export function BewerberAkte({ bewerbung: b, job, kunde, primary, modus = 'kunde', fruehere = [], ausgeblendet = false, ausgeblendetGrund = 'filter', onEinblenden, focus = null, onFocusHandled, onClose, onPatch, onFeedback, onKommentar, onGesellenwerk, onGesellenwerkOptin, gwMailReady = false, onReload }) {
  const anhaengeRef = useRef(null);
  // Beim Öffnen via „Unterlagen"-Spalte zu den Anhängen scrollen.
  useEffect(() => {
    if (focus === 'anhaenge' && anhaengeRef.current) {
      anhaengeRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      onFocusHandled?.();
    }
  }, [focus]);  // eslint-disable-line react-hooks/exhaustive-deps
  const n = b.notiz || {};
  const intern = modus === 'intern';
  const [gwBusy, setGwBusy] = useState(false);
  async function sendeOptin() {
    if (!onGesellenwerkOptin) return;
    setGwBusy(true);
    try { await onGesellenwerkOptin(); await onReload?.(); alert('Opt-in-Mail wurde versendet.'); }
    catch (e) { alert(e.message || 'Versand fehlgeschlagen.'); }
    finally { setGwBusy(false); }
  }
  const struktur = job.kriterien_struktur || { ko: [], muss: [], wunsch: [] };
  const check = n.kriterien_check || {};
  const [akteOriginal, setAkteOriginal] = useState(false);
  const uebersetzt = hatUebersetzung(b);
  const antworten = anzeigeAntworten(b, akteOriginal);
  const anhaenge = Array.isArray(b.anhaenge) ? b.anhaenge : [];
  const amp = ampelOf(n);
  const editierbar = modus === 'intern' && typeof onPatch === 'function';
  const [kommEntwurf, setKommEntwurf] = useState('');
  const [busy, setBusy] = useState(false);
  const [anruf, setAnruf] = useState({ datum: new Date().toISOString().slice(0, 10), ergebnis: 'nicht_erreicht', notiz: '' });
  async function patchIntern(patch) { if (!onPatch) return; try { await onPatch(patch); await onReload?.(); } catch (e) { alert(e.message || 'Speichern fehlgeschlagen.'); } }
  async function addAnruf() {
    const av = Array.isArray(n.anrufversuche) ? n.anrufversuche : [];
    await patchIntern({ anrufversuche: [...av, { datum: anruf.datum || new Date().toISOString().slice(0, 10), ergebnis: anruf.ergebnis, notiz: anruf.notiz }] });
    setAnruf({ datum: new Date().toISOString().slice(0, 10), ergebnis: 'nicht_erreicht', notiz: '' });
  }

  const row = (label, val) => val ? <div style={{ display: 'flex', gap: 8, fontSize: 13, padding: '3px 0' }}><span style={{ color: '#5a5955', minWidth: 130 }}>{label}</span><span style={{ fontWeight: 500 }}>{val}</span></div> : null;
  const checkIcon = v => v === true ? '✓' : v === false ? '✗' : '–';
  const checkCol = v => v === true ? '#16a34a' : v === false ? '#dc2626' : '#9a9994';
  const nextCheck = v => v === true ? false : v === false ? null : true;
  const h3 = { fontSize: 13, textTransform: 'uppercase', letterSpacing: 0.04, color: '#5a5955', margin: '18px 0 6px' };

  async function sendeKommentar() {
    const text = kommEntwurf.trim();
    if (!text || !onKommentar) return;
    setBusy(true);
    try { await onKommentar(text); setKommEntwurf(''); await onReload?.(); }
    catch (e) { alert(e.message || 'Kommentar fehlgeschlagen.'); } finally { setBusy(false); }
  }
  async function setFeedback(patch) {
    if (!onFeedback) return;
    try { await onFeedback(patch); await onReload?.(); } catch (e) { alert(e.message || 'Speichern fehlgeschlagen.'); }
  }

  // Gemeinsamer Verlauf: Eingang + Anrufversuche + Kommentare, chronologisch.
  const events = [];
  if (b.created_at) events.push({ at: b.created_at, rolle: null, autor: null, text: 'Bewerbung eingegangen', typ: 'eingang' });
  for (const a of (n.anrufversuche || [])) if (a?.datum || a?.ts) events.push({ at: a.ts || a.datum, rolle: 'nw', autor: a.nutzer || 'TalentOne', text: `Anrufversuch — ${ANRUF_LABEL[a.ergebnis] || a.ergebnis || 'offen'}${a.notiz ? ` · ${a.notiz}` : ''}`, typ: 'anruf' });
  for (const k of (b.kommentare || [])) events.push({ at: k.created_at, rolle: k.autor_typ, autor: k.autor_name || (k.autor_typ === 'kunde' ? 'Kunde' : 'TalentOne'), text: k.text, typ: 'kommentar' });
  // Vorqual-Änderungen (Punkt 3): „Gehaltswunsch geändert von Kunde: 3,6k → 3,8k"
  for (const v of (Array.isArray(n.vorqual_verlauf) ? n.vorqual_verlauf : [])) {
    if (!v?.ts) continue;
    events.push({ at: v.ts, rolle: v.autor_typ === 'kunde' ? 'kunde' : 'nw', autor: v.autor || (v.autor_typ === 'kunde' ? 'Kunde' : 'TalentOne'),
      text: `${v.feld || v.key} geändert: ${v.von || '—'} → ${v.nach || '—'}`, typ: 'vorqual' });
  }
  events.sort((x, y) => new Date(x.at) - new Date(y.at));

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 120, display: 'flex', justifyContent: 'flex-end' }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', width: 560, maxWidth: '100%', height: '100%', overflowY: 'auto', boxShadow: '-8px 0 30px rgba(0,0,0,0.15)', animation: 'bl-slidein .22s ease' }}>
        <style>{`@keyframes bl-slidein{from{transform:translateX(24px);opacity:.4}to{transform:translateX(0);opacity:1}}`}</style>
        <div style={{ position: 'sticky', top: 0, background: '#fff', borderBottom: '1px solid #f1f1ee', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, zIndex: 1 }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <span style={{ position: 'relative', flexShrink: 0 }}>
              <span style={{ width: 40, height: 40, borderRadius: '50%', background: '#eef0f4', color: '#44474d', fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{initialen(b.name)}</span>
              <span style={{ position: 'absolute', bottom: 0, right: 0, width: 12, height: 12, borderRadius: '50%', background: AMPEL_FARBE[amp], border: '2px solid #fff' }} />
            </span>
            <div>
              <h2 style={{ margin: 0, fontSize: 19, display: 'flex', alignItems: 'center', gap: 8 }}>{b.name || 'Bewerber:in'}{istFremdsprachig(b) && <SprachBadge b={b} />}</h2>
              <div style={{ fontSize: 12, color: '#5a5955' }}>{job.stelle} · Eingang {new Date(b.created_at).toLocaleDateString('de-DE')}</div>
            </div>
          </div>
          <button onClick={onClose} style={{ background: 'transparent', border: '1px solid #ececea', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontSize: 20, lineHeight: 1 }}>×</button>
        </div>
        {ausgeblendet && (
          <div role="status" style={{ margin: '12px 20px 0', padding: '9px 12px', borderRadius: 8, background: '#f3f3f1', border: '1px solid #e2e1dc', fontSize: 12, color: '#5a5955', display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
            <span>{ausgeblendetGrund === 'abgelehnt'
              ? 'Diese Bewerbung ist abgelehnt und deshalb in der Liste ausgeblendet. Die Akte bleibt offen.'
              : 'Diese Bewerbung ist durch die aktuellen Filter in der Liste ausgeblendet. Die Akte bleibt offen.'}</span>
            {onEinblenden && <button type="button" onClick={onEinblenden} style={{ flexShrink: 0, fontSize: 12, padding: '3px 10px', borderRadius: 100, border: '1px solid #d4d2cc', background: '#fff', cursor: 'pointer', fontWeight: 600 }}>Abgelehnte anzeigen</button>}
          </div>
        )}

        <div style={{ padding: 20 }}>
          {fruehere.length > 0 && (
            <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 10, padding: '10px 12px', marginBottom: 16, fontSize: 12.5, color: '#92400e' }}>
              <strong>⚠️ {fruehere.length + 1}× dieselbe Person</strong> (gleiche E-Mail/Telefon an dieser Stelle). Frühere Eingänge: {fruehereEingaengeText(fruehere)}.
            </div>
          )}
          {intern && onGesellenwerk && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
              {b.gesellenwerk ? <GwBadge gw={b.gesellenwerk} /> : <span style={{ fontSize: 12, color: '#9a9994' }}>Nicht im Gesellenwerk-Pool</span>}
              <button onClick={() => onGesellenwerk()} title="Für Gesellenwerk vormerken"
                style={{ fontSize: 12, fontWeight: 700, padding: '5px 11px', borderRadius: 8, border: '1px solid #e0e0dd', background: '#fff', cursor: 'pointer' }}>
                {b.gesellenwerk ? 'Gesellenwerk bearbeiten' : 'Für Gesellenwerk vormerken'}
              </button>
              {b.gesellenwerk && !b.gesellenwerk.einwilligung && onGesellenwerkOptin && (
                <button onClick={sendeOptin} disabled={!gwMailReady || gwBusy}
                  title={gwMailReady ? 'Opt-in-Mail an den Kandidaten senden' : 'Absender-Domain noch nicht verifiziert'}
                  style={{ fontSize: 12, fontWeight: 700, padding: '5px 11px', borderRadius: 8, border: '1px solid #e0e0dd', background: '#fff', color: '#0a0a0a', cursor: (!gwMailReady || gwBusy) ? 'not-allowed' : 'pointer', opacity: (!gwMailReady || gwBusy) ? 0.5 : 1 }}>
                  {gwBusy ? 'Sendet…' : 'Opt-in-Mail senden'}
                </button>
              )}
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', gap: 7, alignItems: 'center', background: '#fafaf8', borderRadius: 100, padding: '5px 12px' }}>
              <span style={{ width: 11, height: 11, borderRadius: '50%', background: AMPEL_FARBE[amp] }} />
              <strong style={{ fontSize: 13 }}>{bearbeitungLabel(b)}</strong>
            </span>
            {n.bewertung ? <span style={{ fontSize: 14, color: '#d97706' }}>{'★'.repeat(n.bewertung)}{'☆'.repeat(5 - n.bewertung)}</span> : null}
            {editierbar && (
              <select value={amp} onChange={e => setFeedbackSafe(onPatch, { ampel: e.target.value === 'offen' ? null : e.target.value }, onReload)}
                style={{ marginLeft: 'auto', border: '1px solid #ececea', borderRadius: 8, padding: '5px 8px', fontSize: 12 }}>
                {AMPELN.map(a => <option key={a.key} value={a.key}>Ampel: {a.label}</option>)}
              </select>
            )}
          </div>

          {/* Interne Bearbeitung (nur modus=intern) */}
          {editierbar && (
            <div style={{ background: '#fafaf8', border: '1px solid #ececea', borderRadius: 10, padding: 12, marginBottom: 14, display: 'grid', gap: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#5a5955' }}>Interne Bearbeitung</div>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={!!n.nw_kontaktiert} onChange={e => patchIntern({ nw_kontaktiert: e.target.checked ? new Date().toISOString().slice(0, 10) : '' })} /> von uns kontaktiert</label>
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={!!n.kunde_kontaktiert} onChange={e => patchIntern({ kunde_kontaktiert: e.target.checked ? new Date().toISOString().slice(0, 10) : '' })} /> dem Kunden vorgestellt</label>
              </div>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>VG-Termin <input type="date" value={(n.vg_vereinbart_am || '').slice(0, 10)} onChange={e => patchIntern({ vg_vereinbart_am: e.target.value || null })} style={{ border: '1px solid #ececea', borderRadius: 6, padding: '4px 6px' }} /></label>
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>Eingestellt <select value={n.eingestellt || 'offen'} onChange={e => patchIntern({ eingestellt: e.target.value })} style={{ border: '1px solid #ececea', borderRadius: 6, padding: '4px 6px' }}>{['offen', 'ja', 'nein'].map(s => <option key={s} value={s}>{s}</option>)}</select></label>
              </div>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>Nächste Aktion
                <input defaultValue={n.naechste_aktion || ''} placeholder="z.B. morgen erneut anrufen"
                  onBlur={e => (e.target.value || '') !== (n.naechste_aktion || '') && patchIntern({ naechste_aktion: e.target.value || null })}
                  style={{ flex: 1, border: '1px solid #ececea', borderRadius: 6, padding: '4px 6px', fontSize: 13 }} />
              </label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 12, color: '#5a5955' }}>Anrufversuch:</strong>
                <input type="date" value={anruf.datum} onChange={e => setAnruf(a => ({ ...a, datum: e.target.value }))} style={{ border: '1px solid #ececea', borderRadius: 6, padding: '4px 6px', fontSize: 12 }} />
                <select value={anruf.ergebnis} onChange={e => setAnruf(a => ({ ...a, ergebnis: e.target.value }))} style={{ border: '1px solid #ececea', borderRadius: 6, padding: '4px 6px', fontSize: 12 }}>
                  <option value="erreicht">erreicht</option><option value="nicht_erreicht">nicht erreicht</option><option value="mailbox">Mailbox</option>
                </select>
                <input placeholder="Notiz" value={anruf.notiz} onChange={e => setAnruf(a => ({ ...a, notiz: e.target.value }))} style={{ flex: 1, minWidth: 100, border: '1px solid #ececea', borderRadius: 6, padding: '4px 6px', fontSize: 12 }} />
                <button onClick={addAnruf} style={{ background: primary, color: '#fff', border: 'none', borderRadius: 6, padding: '5px 12px', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>+ Eintragen</button>
              </div>
            </div>
          )}

          {/* Kundenfeedback — im Portal (onFeedback) immer editierbar; intern read-only Anzeige */}
          {!onFeedback && b.feedback?.status && (
            <div style={{ fontSize: 13, marginBottom: 14 }}><span style={{ color: '#5a5955' }}>Kundenfeedback:</span> <strong style={{ color: FEEDBACK_COLOR[feedbackStatusOf(b)] || '#5a5955' }}>{FEEDBACK_LABEL[feedbackStatusOf(b)]}</strong>{b.feedback.vorstellungsgespraech_am ? ` · VG ${new Date(b.feedback.vorstellungsgespraech_am).toLocaleDateString('de-DE')}` : ''}</div>
          )}
          {onFeedback && (
            <div style={{ background: '#f7f9ff', border: '1px solid #e3e9ff', borderRadius: 10, padding: 12, marginBottom: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#1e40af', marginBottom: 8 }}>{t(kunde, 'Dein Feedback', 'Ihr Feedback')}</div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <label style={{ fontSize: 12, display: 'inline-flex', gap: 6, alignItems: 'center' }}>Status
                  <select value={b.feedback?.status && FEEDBACK_OPTIONS.some(o => o.key === b.feedback.status) ? b.feedback.status : ''}
                    onChange={e => setFeedback({ status: e.target.value || 'neu' })} title={FEEDBACK_HINWEIS}
                    style={{ border: '1px solid #ccd3e6', borderRadius: 8, padding: '5px 8px', fontSize: 12 }}>
                    {FEEDBACK_OPTIONS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select>
                </label>
                <label style={{ fontSize: 12, display: 'inline-flex', gap: 6, alignItems: 'center' }}>VG-Termin
                  <input type="date" value={(b.feedback?.vorstellungsgespraech_am || '').slice(0, 10)}
                    onChange={e => setFeedback({ vorstellungsgespraech_am: e.target.value || null })}
                    style={{ border: '1px solid #ccd3e6', borderRadius: 8, padding: '4px 8px', fontSize: 12 }} />
                </label>
              </div>
            </div>
          )}

          <h3 style={{ ...h3, marginTop: 0 }}>Stammdaten</h3>
          {row('E-Mail', b.email ? <a href={`mailto:${b.email}`}>{b.email}</a> : null)}
          {row('Telefon', b.telefon ? <a href={`tel:${b.telefon}`}>{b.telefon}</a> : null)}
          {row('Quelle', b.quelle || 'funnel')}
          {row('Verfügbarkeit', n.verfuegbarkeit)}
          {row('Gehaltswunsch', n.gehaltswunsch)}
          {row('VG-Termin (intern)', n.vg_vereinbart_am ? new Date(n.vg_vereinbart_am).toLocaleDateString('de-DE') : null)}
          {row('Nächste Aktion', n.naechste_aktion)}
          {row('Eingestellt', n.eingestellt && n.eingestellt !== 'offen' ? n.eingestellt : null)}

          <h3 style={h3}>Kriterien</h3>
          {['ko', 'muss', 'wunsch'].every(k => (struktur[k] || []).length === 0)
            ? <p style={{ fontSize: 12.5, color: '#9a9994', margin: 0 }}>Keine Kriterien hinterlegt.</p>
            : ['ko', 'muss', 'wunsch'].map(kat => (struktur[kat] || []).length > 0 && (
                <div key={kat} style={{ marginBottom: 8 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: kat === 'ko' ? '#b91c1c' : kat === 'muss' ? '#92400e' : '#1e40af', textTransform: 'uppercase' }}>{kat === 'ko' ? 'Ausschluss (KO)' : kat === 'muss' ? 'Muss' : 'Wunsch'}</div>
                  {struktur[kat].map(item => {
                    const v = check[item.id];
                    const inner = (<><span style={{ color: checkCol(v), fontWeight: 700, width: 14, textAlign: 'center' }}>{checkIcon(v)}</span><span>{item.text}</span></>);
                    return editierbar
                      ? <button key={item.id} onClick={() => setFeedbackSafe(onPatch, { kriterien_check: { ...check, [item.id]: nextCheck(v) } }, onReload)}
                          style={{ display: 'flex', gap: 6, padding: '3px 2px', fontSize: 12.5, background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', width: '100%' }}>{inner}</button>
                      : <div key={item.id} style={{ fontSize: 12.5, display: 'flex', gap: 6, padding: '1px 0' }}>{inner}</div>;
                  })}
                </div>
              ))}

          {antworten.length > 0 && <>
            <h3 style={{ ...h3, display: 'flex', alignItems: 'center', gap: 8 }}>
              Funnel-Antworten
              {uebersetzt && <span style={{ fontSize: 11, fontWeight: 500, color: '#5a5955' }}>{akteOriginal ? `Original (${SPRACH_LABEL[spracheVon(b)] || spracheVon(b)})` : `übersetzt aus dem ${SPRACH_LABEL[spracheVon(b)] || spracheVon(b)}en`}</span>}
              {uebersetzt && <button type="button" onClick={() => setAkteOriginal(v => !v)} style={{ marginLeft: 'auto', fontSize: 11.5, background: 'none', border: 'none', color: '#1b3f80', cursor: 'pointer', textDecoration: 'underline', padding: 0 }}>{akteOriginal ? 'Deutsche Fassung' : 'Original anzeigen'}</button>}
            </h3>
            {antworten.map((a, i) => <div key={i} style={{ fontSize: 13, padding: '3px 0' }}><span style={{ color: '#5a5955' }}>{frageTitel(a.frage_text)}:</span> <strong>{a.antwort}{a.ko ? ' ⚠️ (KO)' : ''}</strong></div>)}
          </>}

          {anhaenge.length > 0 && <>
            <h3 ref={anhaengeRef} style={h3}>Anhänge</h3>
            {anhaenge.map((a, i) => <div key={i} style={{ marginBottom: 6 }}><AnhangItem a={a} index={i} /><ShareControls a={a} /></div>)}
          </>}

          {n.notizen && <>
            <h3 style={h3}>Interne Notiz</h3>
            <div style={{ fontSize: 13, whiteSpace: 'pre-wrap', background: '#fafaf8', borderRadius: 8, padding: 10 }}>{n.notizen}</div>
          </>}

          {/* Gemeinsamer Verlauf (beide Modi) */}
          <h3 style={h3}>Verlauf</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {events.length === 0 && <p style={{ fontSize: 12.5, color: '#9a9994', margin: 0 }}>Noch keine Ereignisse.</p>}
            {events.map((e, i) => {
              const kunde_ev = e.rolle === 'kunde';
              return (
                <div key={i} style={{ display: 'flex', gap: 8, fontSize: 13 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', marginTop: 5, flexShrink: 0, background: e.typ === 'kommentar' ? (kunde_ev ? '#1e40af' : '#6b7280') : '#d4d4d0' }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 11, color: '#9a9994' }}>
                      {new Date(e.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}
                      {e.autor && <> · <strong style={{ color: kunde_ev ? '#1e40af' : '#5a5955' }}>{e.autor}</strong> ({kunde_ev ? 'Kunde' : 'TalentOne'})</>}
                    </div>
                    <div style={{ whiteSpace: 'pre-wrap' }}>{e.text}</div>
                  </div>
                </div>
              );
            })}
          </div>
          {onKommentar && (
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <textarea rows={2} value={kommEntwurf} onChange={e => setKommEntwurf(e.target.value)} placeholder="Kommentar schreiben…"
                style={{ flex: 1, border: '1px solid #ececea', borderRadius: 8, padding: '8px 10px', fontSize: 13, fontFamily: 'inherit', resize: 'vertical' }} />
              <button onClick={sendeKommentar} disabled={busy || !kommEntwurf.trim()}
                style={{ background: primary, color: '#fff', border: 'none', borderRadius: 8, padding: '0 16px', cursor: 'pointer', fontWeight: 700, fontSize: 13 }}>Senden</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// Wert eines Standard-Vorqualifizierungsfeldes an einer Bewerbung auflösen:
// notiz_feld-Felder spiegeln eine bestehende Notiz-Spalte, sonst std_<id> im
// vorqualifizierung_werte-Objekt (intern wie Portal gleich befüllt).
function standardWert(b, feld) {
  if (feld.notiz_feld) return b.notiz?.[feld.notiz_feld] ?? '';
  return b.vorqualifizierung_werte?.[feld.std_key] ?? b.notiz?.vorqualifizierung_werte?.[feld.std_key] ?? '';
}

// Eine Standard-Vorqual-Zelle: janein = Toggle-Chip, select = Dropdown,
// text/zahl = Inline-Input (PLZ: 5-stellig geprüft). Portal (editable=false) read-only.
function StandardVorqualCell({ feld, value, editable, onSave, inlineSel }) {
  const leer = <span style={{ color: '#9a9994' }}>—</span>;
  if (!editable) {
    return value ? <span>{value}</span> : leer;
  }
  if (feld.typ === 'janein') {
    const next = (value === '' || value == null) ? 'Ja' : value === 'Ja' ? 'Nein' : '';
    const bg = value === 'Ja' ? '#dcfce7' : value === 'Nein' ? '#fee2e2' : '#f1f1ee';
    const col = value === 'Ja' ? '#166534' : value === 'Nein' ? '#991b1b' : '#9a9994';
    return (
      <button type="button" onClick={() => onSave(next)} title="Ja / Nein / — (klicken zum Wechseln)"
        style={{ fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 100, border: '1px solid #e0e0dd', background: bg, color: col, cursor: 'pointer', minWidth: 42 }}>
        {value || '—'}
      </button>
    );
  }
  if (feld.typ === 'select' && Array.isArray(feld.optionen) && feld.optionen.length) {
    return (
      <select value={value || ''} onChange={e => onSave(e.target.value)} style={inlineSel}>
        <option value="">—</option>
        {feld.optionen.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  const isPlz = feld.validierung === 'plz';
  const isZahl = feld.typ === 'zahl';
  return (
    <input
      defaultValue={value || ''}
      inputMode={isPlz || isZahl ? 'numeric' : undefined}
      maxLength={isPlz ? 5 : undefined}
      placeholder="—"
      onBlur={e => {
        const v = e.target.value.trim();
        if (v === (value || '')) return;
        if (isPlz && v && !/^\d{5}$/.test(v)) { alert('Bitte eine 5-stellige PLZ eingeben.'); e.target.value = value || ''; return; }
        onSave(v);
      }}
      style={{ ...inlineSel, maxWidth: isPlz ? 72 : 120 }}
    />
  );
}

const ANRUF_LABEL = { erreicht: 'erreicht', nicht_erreicht: 'nicht erreicht', mailbox: 'Mailbox' };

// Inline-Anruf (Block A): 📞 öffnet ein Mini-Popover „Erreicht / Nicht erreicht" + optionales
// Ergebnis. Protokolliert einen Anrufversuch (Zeitstempel + Nutzer); die Zelle zeigt klein
// „zuletzt 02.11. · nicht erreicht · 3×". Die abgeleitete Bearbeitung springt nach dem Reload.
function AnrufCell({ bewerbung, onLog, canLog }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const av = (Array.isArray(bewerbung.notiz?.anrufversuche) ? bewerbung.notiz.anrufversuche : []).filter(a => a?.datum || a?.ts);
  const last = av.slice().sort((a, b) => new Date(b.ts || b.datum) - new Date(a.ts || a.datum))[0] || null;
  async function log(erreicht) {
    setBusy(true);
    try { await onLog({ erreicht, notiz: text }); setText(''); setOpen(false); }
    finally { setBusy(false); }
  }
  return (
    <div style={{ position: 'relative', display: 'inline-block' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        {canLog && (
          <button type="button" onClick={() => setOpen(o => !o)} title="Anruf protokollieren"
            style={{ fontSize: 13, lineHeight: 1, padding: '3px 7px', borderRadius: 6, border: '1px solid #e0e0dd', background: open ? '#eef2ff' : '#fff', cursor: 'pointer' }}>📞</button>
        )}
        {last ? (
          <span style={{ fontSize: 10.5, color: '#5a5955', whiteSpace: 'nowrap' }} title={last.nutzer ? `zuletzt von ${last.nutzer}` : undefined}>
            {new Date(last.ts || last.datum).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} · {ANRUF_LABEL[last.ergebnis] || 'offen'} · {av.length}×
          </span>
        ) : (!canLog && <span style={{ color: '#9a9994' }}>—</span>)}
      </div>
      {open && canLog && (
        <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4, zIndex: 20, background: '#fff', border: '1px solid #e0e0dd', borderRadius: 10, boxShadow: '0 6px 24px rgba(0,0,0,0.14)', padding: 10, width: 220 }}>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            <button type="button" disabled={busy} onClick={() => log(true)}
              style={{ flex: 1, fontSize: 12, fontWeight: 700, padding: '6px 8px', borderRadius: 6, border: '1px solid #bbf7d0', background: '#dcfce7', color: '#166534', cursor: 'pointer' }}>Erreicht</button>
            <button type="button" disabled={busy} onClick={() => log(false)}
              style={{ flex: 1, fontSize: 12, fontWeight: 700, padding: '6px 8px', borderRadius: 6, border: '1px solid #fecaca', background: '#fee2e2', color: '#991b1b', cursor: 'pointer' }}>Nicht erreicht</button>
          </div>
          <input value={text} onChange={e => setText(e.target.value)} placeholder="Ergebnis (optional)"
            onKeyDown={e => { if (e.key === 'Escape') { setOpen(false); setText(''); } }}
            style={{ width: '100%', boxSizing: 'border-box', fontSize: 12, padding: '5px 7px', border: '1px solid #e0e0dd', borderRadius: 6 }} />
          <div style={{ textAlign: 'right', marginTop: 6 }}>
            <button type="button" onClick={() => { setOpen(false); setText(''); }} style={{ fontSize: 11, color: '#5a5955', background: 'transparent', border: 'none', cursor: 'pointer' }}>schließen</button>
          </div>
        </div>
      )}
    </div>
  );
}

// Intern-Edit (onPatch) + Reload in einem.
async function setFeedbackSafe(onPatch, patch, onReload) {
  if (!onPatch) return;
  try { await onPatch(patch); await onReload?.(); } catch (e) { alert(e.message || 'Speichern fehlgeschlagen.'); }
}

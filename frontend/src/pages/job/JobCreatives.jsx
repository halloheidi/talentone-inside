import { useEffect, useRef, useState } from 'react';
import { useJob } from '../JobView.jsx';
import { api } from '../../lib/api.js';
import { fileToBase64, downloadFromUrl } from '../../lib/files.js';
import Modal from '../../components/Modal.jsx';
import Icon from '../../components/Icon.jsx';
import Lightbox from '../../components/Lightbox.jsx';
import MultiPhotoUpload from '../../components/MultiPhotoUpload.jsx';
import UploadCreativesModal from '../../components/UploadCreativesModal.jsx';
import LogoPositionModal from '../../components/LogoPositionModal.jsx';
import TextPositionModal from '../../components/TextPositionModal.jsx';
import LogoRefreshModal from '../../components/LogoRefreshModal.jsx';
import CreativeEditModal from '../../components/CreativeEditModal.jsx';
import LayoutVorlageModal from '../../components/LayoutVorlageModal.jsx';
import AnimierenModal from '../../components/AnimierenModal.jsx';
import UebersetzungModal from '../../components/UebersetzungModal.jsx';
import { FreigabeBadge, istGesperrt } from '../../components/FreigabeBadge.jsx';
import { ZielFunnelHinweis } from '../../components/FunnelSprache.jsx';

// Mini-Schema-Thumbnails der deterministischen Layout-Vorlagen (rein CSS, kein Asset).
const LAYOUT_VORLAGEN_META = [
  { id: 'A', name: 'Frage + Glow-Headline + Team', hint: 'Dunkles Foto, Hook-Balken oben, riesiger Glow-Titel, Person unten, Logo unten mittig.' },
  { id: 'B', name: 'Person links + Textblock rechts', hint: 'Logo oben, Person links freigestellt, rechts Versal-Textblock, Titel unten mit Glow.' },
];

// Spruch-Vorschläge kommen als { text, kategorie } (KI-verbesserte Varianten als
// String) — beides defensiv behandeln.
const spruchText = s => (typeof s === 'string' ? s : (s?.text || ''));
const spruchKat = s => (typeof s === 'string' ? '' : (s?.kategorie || ''));
// Nach Schmerz-Kategorie gruppieren, Reihenfolge des ersten Auftretens beibehalten.
function groupSprueche(list) {
  const groups = new Map();
  for (const s of list || []) {
    const k = spruchKat(s) || 'Vorschläge';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  return [...groups.entries()];
}

export default function JobCreatives() {
  const { job, kunde, reload: reloadJob, startCreatives, startReel } = useJob();
  // Ein-Mal-Default: wenn Kunde KI-Bilder ablehnt, direkt in Overlay-Modus starten.
  useEffect(() => {
    if (kunde?.keine_ki_bilder && mode === 'ki') setMode('overlay');
    // eslint-disable-next-line
  }, [kunde?.id]);

  // Modus — bei Kunden ohne KI-Freigabe automatisch 'overlay' als Default
  const [mode, setMode] = useState('ki'); // 'ki' | 'foto' | 'overlay'

  // Motive (Modus KI)
  const [vorschlaege, setVorschlaege] = useState([]);
  const [loadingVorschlaege, setLoadingVorschlaege] = useState(false);
  const [auswahl, setAuswahl] = useState('');
  const [eigenes, setEigenes] = useState('');

  // Spruch / Headline (beide Modi)
  const [spruchVorschlaege, setSpruchVorschlaege] = useState([]);
  const [loadingSprueche, setLoadingSprueche] = useState(false);
  const [spruch, setSpruch] = useState('');
  const [verbessertVarianten, setVerbessertVarianten] = useState([]);
  const [verbessernBusy, setVerbessernBusy] = useState(false);
  const [kontextHinweis, setKontextHinweis] = useState('');
  const [spruechAusBild, setSpruechAusBild] = useState(false); // letzter Vorschlag basierte auf Vision

  // Personen-Referenzen (gemeinsame Liste für beide Modi)
  const [personen, setPersonen] = useState([]);
  const [gesperrteZeigen, setGesperrteZeigen] = useState(false); // vom Kunden gesperrte Fotos einblenden
  const [personId, setPersonId] = useState(null);     // ausgewählte Person (Modus KI)
  const [fotoId, setFotoId] = useState(null);         // ausgewähltes Hintergrund-Foto (Modus Foto)
  const [verbessernFoto, setVerbessernFoto] = useState(null); // r-Objekt für Modal
  const [animierenFoto, setAnimierenFoto] = useState(null);   // r-Objekt für "Animieren"-Modal
  const [retryBusy, setRetryBusy] = useState(new Set());      // laufende Animations-Retries
  const animatePollRef = useRef(null);

  // Upload
  const [logoUploading, setLogoUploading] = useState(false);
  const logoInputRef = useRef(null);
  const [showCreativeUpload, setShowCreativeUpload] = useState(false);

  // Stilvorlagen
  const [stilvorlagen, setStilvorlagen] = useState([]);
  const [stilvorlageId, setStilvorlageId] = useState(null);
  const [stilLightboxIndex, setStilLightboxIndex] = useState(null);

  // Layout-Vorlagen (deterministisch, mode==='layout')
  const [layoutVorlage, setLayoutVorlage] = useState('A'); // 'A' | 'B'
  const [showLayoutModal, setShowLayoutModal] = useState(false);

  // Generation
  const [varianten, setVarianten] = useState(1);
  // Ausgabeformate (Mehrfachauswahl): 1:1 / 4:5 / 9:16. Default = 1:1 + 9:16.
  // Strikte CI-Farben (default vom Kunden) + Typo-Stil-Preset für den Strikt-Modus.
  const [ciStrikt, setCiStrikt] = useState(false);
  const [textStil, setTextStil] = useState('clean');
  const [textStile, setTextStile] = useState([]);
  useEffect(() => { setCiStrikt(!!kunde?.ci_farben_strikt); }, [kunde?.id, kunde?.ci_farben_strikt]);
  useEffect(() => { api('/creatives/text-stile').then(r => setTextStile(r.stile || [])).catch(() => {}); }, []);

  const [genFormats, setGenFormats] = useState(['quadrat', 'story']);
  const toggleGenFormat = (f) => setGenFormats(prev =>
    prev.includes(f) ? (prev.length > 1 ? prev.filter(x => x !== f) : prev) : [...prev, f]);
  const [logoAufKleidungGen, setLogoAufKleidungGen] = useState(false); // Logo aufs Motiv (Kleidung/Fahrzeug)
  const [logoKleidungModusGen, setLogoKleidungModusGen] = useState('voll'); // 'voll' = komplett inkl. Schriftzug | 'icon'
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState('');
  const [creatives, setCreatives] = useState([]);
  // Neukundengewinnung: Ad-Copies zum Zuordnen an einzelne Creatives.
  const istNeukunden = job.projekttyp === 'neukundengewinnung';
  const [adcopies, setAdcopies] = useState([]);
  const [logoPosTarget, setLogoPosTarget] = useState(null);
  const [textPosTarget, setTextPosTarget] = useState(null);
  const [loadingGalerie, setLoadingGalerie] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  // Sprachvariante: Galerie-Filter + laufende Übersetzung (Hintergrund-Lauf am Server).
  const [sprachFilter, setSprachFilter] = useState('de');
  // Funnels je Sprache (für „Ziel-Funnel: …"-Hinweis beim PL-Set).
  const [funnelListe, setFunnelListe] = useState([]);
  useEffect(() => {
    api(`/funnels?job_id=${job.id}`).then(r => setFunnelListe(r.funnels || [])).catch(() => setFunnelListe([]));
  }, [job.id]);
  const [zielSprache, setZielSprache] = useState('pl');
  const [sprachLauf, setSprachLauf] = useState(null);
  const [uebersetzungTarget, setUebersetzungTarget] = useState(null);
  const [showLogoRefresh, setShowLogoRefresh] = useState(false);
  const [logoVeraltet, setLogoVeraltet] = useState(0); // Anzahl Creatives mit altem Logo (fuer Banner)
  const [expected, setExpected] = useState(0);
  const pollRef = useRef(null);

  // Rework
  const [reworkTarget, setReworkTarget] = useState(null);
  const [reworkMotiv, setReworkMotiv] = useState('');
  const [editTarget, setEditTarget] = useState(null);      // Creative fuer "Gezielt ändern"
  const [editInitialWunsch, setEditInitialWunsch] = useState('');
  const [reworkBusy, setReworkBusy] = useState(false);
  const reworkAbortRef = useRef(null);

  // Lightbox
  const [lightboxIndex, setLightboxIndex] = useState(null);
  const [refLightboxIndex, setRefLightboxIndex] = useState(null); // Referenzbilder/Kundenfotos

  // Reel-Generierung pro Parent-Creative-ID (zeigt Loading-State)
  const [reelBusy, setReelBusy] = useState(() => new Set());
  const reelPollRefs = useRef(new Map()); // parentId → intervalId

  // Story-Ableitung (9:16) pro Feed-Creative-ID
  const [storyBusy, setStoryBusy] = useState(() => new Set());
  const [bulkStoryBusy, setBulkStoryBusy] = useState(false);
  const storyPollRefs = useRef(new Map()); // parentId → intervalId
  const storyErrTsRef = useRef(0);          // dedupe: nur einmal pro Fehler alerten

  function buildFilename(c) {
    const stelle = (job.stelle || 'creative').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    const ts = new Date(c.created_at).toISOString().slice(0, 10);
    const ext = c.typ === 'video' ? 'mp4' : 'png';
    return `${stelle}-${c.format}-${ts}-${c.id.slice(0, 6)}.${ext}`;
  }

  async function onReel(creative) {
    if (reelBusy.has(creative.id)) return;
    const cost = '~1 USD pro Reel';
    if (!confirm(`Reel-Generierung dauert 1-3 Minuten und kostet ${cost}. Fortfahren?`)) return;
    try {
      await api(`/creatives/${creative.id}/reel`, { method: 'POST' });
      setReelBusy(prev => { const n = new Set(prev); n.add(creative.id); return n; });
      startReelPolling(creative.id);
      // Persistenter Banner
      startReel?.(creative.id);
    } catch (err) {
      alert(`Reel-Start fehlgeschlagen: ${err.message}`);
    }
  }

  function startReelPolling(parentId) {
    if (reelPollRefs.current.has(parentId)) return;
    const startedAt = Date.now();
    // Reels brauchen 2-8 Min. Kein harter Timeout — Polling läuft mit Backoff
    // weiter bis Reel da ist oder User die Seite verlässt.
    let timer = null;
    async function tick() {
      try {
        const res = await api(`/creatives?job_id=${job.id}`);
        const list = res.creatives || [];
        const reel = list.find(c => c.parent_id === parentId && c.typ === 'video');
        if (reel) {
          if (timer) clearTimeout(timer);
          reelPollRefs.current.delete(parentId);
          setCreatives(list);
          setReelBusy(prev => { const n = new Set(prev); n.delete(parentId); return n; });
          return;
        }
      } catch (err) { console.warn('[reel-poll]', err.message); }
      const elapsedMin = (Date.now() - startedAt) / 60_000;
      const delay = elapsedMin > 15 ? 30_000
                  : elapsedMin > 6  ? 15_000
                  : 6_000;
      timer = setTimeout(tick, delay);
      reelPollRefs.current.set(parentId, timer);
    }
    timer = setTimeout(tick, 6_000);
    reelPollRefs.current.set(parentId, timer);
  }

  // ── Story (9:16) aus Feed-Creative ableiten ──
  async function onDeriveStory(creative) {
    if (storyBusy.has(creative.id)) return;
    if (!confirm('9:16-Story aus diesem Feed-Creative ableiten?\n\nDas Motiv wird per KI nach oben/unten zu Hochformat erweitert (dauert ~30-60 Sek). Die Story erscheint automatisch in der Galerie.')) return;
    try {
      await api(`/creatives/${creative.id}/story-ableiten`, { method: 'POST' });
      setStoryBusy(prev => { const n = new Set(prev); n.add(creative.id); return n; });
      startStoryPolling(creative.id);
      startCreatives?.(1);
    } catch (err) {
      alert(`Story-Ableitung fehlgeschlagen: ${err.message}`);
    }
  }

  // ── Feed 4:5 aus 1:1-Creative ableiten (reuse storyBusy-Set für den Spinner) ──
  async function onDeriveFeed(creative) {
    if (storyBusy.has(creative.id)) return;
    if (!confirm('4:5-Feed-Version aus diesem 1:1-Creative ableiten?\n\nDas Motiv wird per KI dezent nach oben/unten erweitert und mittig auf 4:5 beschnitten (dauert ~30-60 Sek). Erscheint automatisch in der Galerie.')) return;
    try {
      await api(`/creatives/${creative.id}/feed-ableiten`, { method: 'POST' });
      setStoryBusy(prev => { const n = new Set(prev); n.add(creative.id); return n; });
      startStoryPolling(creative.id);
      startCreatives?.(1);
    } catch (err) {
      alert(`4:5-Ableitung fehlgeschlagen: ${err.message}`);
    }
  }

  async function onDeriveStoriesAlle() {
    const feed = creatives.filter(c => c.format === 'quadrat' && c.typ !== 'video');
    const hatStory = new Set(creatives.filter(c => c.format === 'story' && c.parent_id).map(c => c.parent_id));
    const offen = feed.filter(c => !hatStory.has(c.id));
    if (!offen.length) { alert('Alle Feed-Creatives haben bereits eine Story-Ableitung.'); return; }
    if (!confirm(`Aus ${offen.length} Feed-Creative(s) je eine 9:16-Story ableiten?\n\nLäuft nacheinander, je ~30-60 Sek. Die Stories erscheinen automatisch in der Galerie.`)) return;
    setBulkStoryBusy(true);
    try {
      const res = await api('/creatives/story-ableiten-alle', { method: 'POST', body: { job_id: job.id } });
      for (const c of offen) {
        setStoryBusy(prev => { const n = new Set(prev); n.add(c.id); return n; });
        startStoryPolling(c.id);
      }
      if (res.started) startCreatives?.(res.started);
    } catch (err) {
      alert(`Sammel-Ableitung fehlgeschlagen: ${err.message}`);
    } finally { setBulkStoryBusy(false); }
  }

  function startStoryPolling(parentId) {
    if (storyPollRefs.current.has(parentId)) return;
    const startedAt = Date.now();
    let timer = null;
    const stop = () => { if (timer) clearTimeout(timer); storyPollRefs.current.delete(parentId); setStoryBusy(prev => { const n = new Set(prev); n.delete(parentId); return n; }); };
    async function tick() {
      try {
        const res = await api(`/creatives?job_id=${job.id}`);
        const list = res.creatives || [];
        const story = list.find(c => c.parent_id === parentId && c.format === 'story' && c.typ !== 'video');
        if (story) { setCreatives(list); stop(); return; }
        const genErr = res.last_generation_error;
        if (genErr && genErr.ts > startedAt) {
          stop();
          // Fehler nur einmal pro Vorfall zeigen (mehrere Poller teilen sich den Job-Fehler).
          if (genErr.ts > storyErrTsRef.current) {
            storyErrTsRef.current = genErr.ts;
            alert(`Story-Ableitung fehlgeschlagen: ${genErr.friendly || genErr.error || 'Unbekannter Fehler'}\n\nÜber „Story (9:16) ableiten" erneut versuchen.`);
            api('/creatives/clear-error', { method: 'POST', body: { job_id: job.id } }).catch(() => {});
          }
          return;
        }
      } catch (err) { console.warn('[story-poll]', err.message); }
      const elapsedMin = (Date.now() - startedAt) / 60_000;
      timer = setTimeout(tick, elapsedMin > 6 ? 15_000 : 5_000);
      storyPollRefs.current.set(parentId, timer);
    }
    timer = setTimeout(tick, 5_000);
    storyPollRefs.current.set(parentId, timer);
  }
  useEffect(() => () => {
    storyPollRefs.current.forEach(timer => clearTimeout(timer));
  }, []);

  useEffect(() => () => {
    reelPollRefs.current.forEach(timer => clearTimeout(timer));
    reelPollRefs.current.clear();
  }, []);

  // ── Animierte Variante: pollt, solange ein higgsfield_video noch 'processing' ist ──
  function startAnimatePolling() {
    if (animatePollRef.current) return;
    const startedAt = Date.now();
    async function tick() {
      try {
        const res = await api(`/creatives?job_id=${job.id}`);
        const list = res.creatives || [];
        setCreatives(list);
        const pending = list.some(c => c.quelle === 'higgsfield_video' && c.status === 'processing');
        if (!pending) { clearTimeout(animatePollRef.current); animatePollRef.current = null; return; }
      } catch (err) { console.warn('[animate-poll]', err.message); }
      const elapsedMin = (Date.now() - startedAt) / 60_000;
      animatePollRef.current = setTimeout(tick, elapsedMin > 6 ? 15_000 : 6_000);
    }
    animatePollRef.current = setTimeout(tick, 6_000);
  }
  useEffect(() => () => { if (animatePollRef.current) clearTimeout(animatePollRef.current); }, []);

  async function onAnimateRetry(creative) {
    if (retryBusy.has(creative.id)) return;
    setRetryBusy(prev => { const n = new Set(prev); n.add(creative.id); return n; });
    try {
      await api(`/creatives/${creative.id}/animieren-retry`, { method: 'POST' });
      startAnimatePolling();
    } catch (err) {
      alert(`Erneuter Versuch fehlgeschlagen: ${err.message}`);
    } finally {
      setRetryBusy(prev => { const n = new Set(prev); n.delete(creative.id); return n; });
    }
  }

  async function downloadCreative(c, e) {
    e?.stopPropagation();
    try {
      await downloadFromUrl(c.bild_url, buildFilename(c));
    } catch (err) {
      alert(err.message);
    }
  }

  const requestedFor = useRef(null);
  const motiv = (eigenes.trim() || auswahl).trim();

  /* ───── Galerie ───── */
  function loadGalerie() {
    setLoadingGalerie(true);
    const archivedParam = showArchived ? '&archived=true' : '';
    api(`/creatives?job_id=${job.id}${archivedParam}`)
      .then(res => setCreatives(res.creatives || []))
      .catch(() => {})
      .finally(() => setLoadingGalerie(false));
  }
  useEffect(() => { loadGalerie(); /* eslint-disable-next-line */ }, [job.id, showArchived]);

  /* ───── Sprachvariante ───── */
  const sprachen = [...new Set(creatives.map(c => c.sprache || 'de'))];
  const sichtbar = sprachFilter === 'alle' ? creatives : creatives.filter(c => (c.sprache || 'de') === sprachFilter);
  const SPRACH_NAME = { de: 'Deutsch', pl: 'Polnisch' };

  function pollSprachLauf() {
    api(`/creatives/uebersetzen-status?job_id=${job.id}`).then(res => {
      setSprachLauf(res.status);
      if (res.status?.laeuft) setTimeout(pollSprachLauf, 6000);
      loadGalerie();
    }).catch(() => {});
  }
  useEffect(() => {
    api(`/creatives/uebersetzen-status?job_id=${job.id}`).then(res => {
      if (res.status?.laeuft) { setSprachLauf(res.status); setTimeout(pollSprachLauf, 6000); }
    }).catch(() => {});
    // eslint-disable-next-line
  }, [job.id]);

  async function onUebersetzen() {
    const de = creatives.filter(c => (c.sprache || 'de') === 'de' && c.typ === 'bild');
    if (!de.length) { alert('Keine deutschen Bild-Creatives zum Übersetzen.'); return; }
    if (!confirm(`Alle ${de.length} deutschen Bild-Creatives nach ${SPRACH_NAME[zielSprache]} übersetzen?\n\nDie Originale bleiben unverändert. Strikt-/Layout-Creatives werden nur neu beschriftet; bei KI-Creatives wird der deutsche Text aus dem Bild entfernt (1 Bild-Credit je Creative, ~1 Min). Bereits übersetzte werden übersprungen. Alles bleibt Entwurf.`)) return;
    try {
      const res = await api('/creatives/uebersetzen', { method: 'POST', body: { job_id: job.id, sprache: zielSprache } });
      if (!res.gestartet) { alert(res.hinweis || 'Nichts zu tun.'); return; }
      window.dispatchEvent(new Event('lauf-gestartet'));
      setSprachLauf(res.status);
      setSprachFilter(zielSprache);
      setTimeout(pollSprachLauf, 4000);
    } catch (err) { alert('Übersetzen fehlgeschlagen: ' + err.message); }
  }

  // Ad-Copies einmalig laden (nur Neukundengewinnung) — für die Zuordnung pro Creative.
  useEffect(() => {
    if (!istNeukunden) return;
    api(`/adcopies?job_id=${job.id}`)
      .then(res => setAdcopies(res.adcopies || []))
      .catch(() => {});
    // eslint-disable-next-line
  }, [job.id, istNeukunden]);

  async function setCreativeAdcopy(creative, val) {
    const adcopy_id = val || null;
    try {
      await api(`/creatives/${creative.id}/adcopy`, { method: 'PATCH', body: { adcopy_id } });
      setCreatives(prev => prev.map(c => c.id === creative.id ? { ...c, adcopy_id } : c));
    } catch (err) {
      alert(`Zuordnung fehlgeschlagen: ${err.message}`);
    }
  }
  function adcopyLabel(a) {
    const u = a.ueberschriften || [];
    return `${a.stil || 'Copy'}${u[0] ? ' · ' + u[0] : ''}`;
  }

  // Banner-Info: wie viele aktive Creatives tragen noch die alte Logo-Fassung?
  function loadLogoStatus() {
    api(`/creatives/logo-refresh-info?job_id=${job.id}`)
      .then(res => setLogoVeraltet((res.creatives || []).filter(c => c.swappable && c.veraltet).length))
      .catch(() => setLogoVeraltet(0));
  }
  useEffect(() => { if (!showArchived) loadLogoStatus(); /* eslint-disable-next-line */ }, [job.id, showArchived, kunde?.logo_uploaded_at]);

  // Stilvorlagen einmalig laden
  useEffect(() => {
    api('/stilvorlagen')
      .then(res => {
        const list = res.stilvorlagen || [];
        setStilvorlagen(list);
        if (list.length && !stilvorlageId) setStilvorlageId(list[0].id);
      })
      .catch(() => setStilvorlagen([]));
    // eslint-disable-next-line
  }, []);

  /* ───── Kunden-Kommentare aus Review laden ───── */
  const [reviewKommentare, setReviewKommentare] = useState({}); // { 'creative_<id>': text, ... }
  const [reviewStatus, setReviewStatus] = useState(null);
  useEffect(() => {
    let cancelled = false;
    api(`/jobs/${job.id}/export/review`)
      .then(res => {
        if (cancelled) return;
        const k = res.review?.kommentare;
        setReviewKommentare(k && typeof k === 'object' ? k : {});
        setReviewStatus(res.review?.status || null);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [job.id]);

  /* ───── Personen / Referenzbilder ───── */
  function loadPersonen() {
    if (!kunde?.id) return;
    api(`/kunden/${kunde.id}/referenzbilder`)
      .then(res => setPersonen((res.referenzbilder || []).filter(r => r.typ === 'foto')))
      .catch(() => {});
  }
  useEffect(() => { loadPersonen(); /* eslint-disable-next-line */ }, [kunde?.id]);

  /* ───── Motiv-Vorschläge ───── */
  useEffect(() => {
    if (requestedFor.current === job.id) return;
    requestedFor.current = job.id;
    setVorschlaege([]);
    setAuswahl('');
    setLoadingVorschlaege(true);
    api('/creatives/motiv-vorschlaege', { method: 'POST', body: { job_id: job.id } })
      .then(res => setVorschlaege(res.motive || []))
      .catch(err => setGenerateError(`Vorschläge: ${err.message}`))
      .finally(() => setLoadingVorschlaege(false));
  }, [job.id]);

  async function reloadVorschlaege() {
    setLoadingVorschlaege(true);
    setGenerateError('');
    try {
      const res = await api('/creatives/motiv-vorschlaege', { method: 'POST', body: { job_id: job.id } });
      setVorschlaege(res.motive || []);
      setAuswahl('');
    } catch (err) {
      setGenerateError(`Vorschläge: ${err.message}`);
    } finally {
      setLoadingVorschlaege(false);
    }
  }

  /* ───── Spruch-Vorschläge (beide Modi, mit optionalem Vision-Input) ───── */
  // Aktuell gewähltes Bild für Vision-Analyse (foto-Modus: Hintergrund, ki-Modus: Person)
  const aktivesBildId = mode === 'foto' ? fotoId : personId;
  const aktivesBildUrl = aktivesBildId
    ? (personen.find(p => p.id === aktivesBildId)?.bild_url || null)
    : null;

  // Vom Kunden gesperrte Fotos ('nein') im Picker standardmäßig ausblenden.
  const gesperrteAnzahl = personen.filter(istGesperrt).length;
  const sichtbarePersonen = gesperrteZeigen ? personen : personen.filter(p => !istGesperrt(p));

  useEffect(() => {
    // Beim ersten Mount für diesen Job Text-basierte Sprüche vorladen (ohne Bild)
    let cancelled = false;
    setSpruchVorschlaege([]);
    setSpruechAusBild(false);
    setLoadingSprueche(true);
    api('/creatives/spruch-vorschlaege', { method: 'POST', body: { job_id: job.id } })
      .then(res => { if (!cancelled) setSpruchVorschlaege(res.sprueche || []); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingSprueche(false); });
    return () => { cancelled = true; };
  }, [job.id]);

  async function reloadSpruchVorschlaege(useVision = false) {
    setLoadingSprueche(true);
    setVerbessertVarianten([]);
    try {
      const body = { job_id: job.id, motiv: motiv || undefined };
      if (useVision && aktivesBildUrl) {
        body.bild_url = aktivesBildUrl;
        body.kontext_hinweis = kontextHinweis.trim() || undefined;
      }
      const res = await api('/creatives/spruch-vorschlaege', { method: 'POST', body });
      setSpruchVorschlaege(res.sprueche || []);
      setSpruechAusBild(!!res.used_vision);
    } catch (err) {
      alert(`Spruch-Vorschläge: ${err.message}`);
    } finally {
      setLoadingSprueche(false);
    }
  }

  async function verbessereDenSpruch() {
    if (!spruch.trim()) return;
    setVerbessernBusy(true);
    setVerbessertVarianten([]);
    try {
      const res = await api('/creatives/spruch-verbessern', {
        method: 'POST',
        body: { job_id: job.id, spruch: spruch.trim() },
      });
      setVerbessertVarianten(res.varianten || []);
    } catch (err) {
      alert(`Verbessern: ${err.message}`);
    } finally {
      setVerbessernBusy(false);
    }
  }

  /* ───── Logo-Upload ───── */
  async function onLogoChange(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLogoUploading(true);
    try {
      const fileData = await fileToBase64(file);
      await api(`/kunden/${kunde.id}/logo`, {
        method: 'POST',
        body: { fileData, fileName: file.name, contentType: file.type || 'image/png' },
      });
      await reloadJob();
    } catch (err) {
      alert(`Logo-Upload fehlgeschlagen: ${err.message}`);
    } finally {
      setLogoUploading(false);
    }
  }

  async function deletePerson(id) {
    if (!confirm('Foto löschen?')) return;
    try {
      await api(`/kunden/referenzbilder/${id}`, { method: 'DELETE' });
      setPersonen(prev => prev.filter(r => r.id !== id));
      if (personId === id) setPersonId(null);
      if (fotoId === id) setFotoId(null);
    } catch (err) { alert(err.message); }
  }

  /* ───── Polling (mit Backoff statt hartem Timeout) ─────
   * Phase 1 (0–5 Min):  alle 4s pollen — primäres Fenster
   * Phase 2 (5–15 Min): alle 15s pollen — Hintergrund-Banner zeigen
   * Phase 3 (>15 Min):  alle 30s pollen, dezenter Hinweis statt Fehler
   * Endet nur wenn alle erwarteten Creatives da sind ODER User die Seite verlässt. */
  function stopPolling() {
    if (pollRef.current) { clearTimeout(pollRef.current); pollRef.current = null; }
  }
  function startPolling(baselineCount, expectedNew) {
    stopPolling();
    const startedAt = Date.now();

    async function tick() {
      try {
        const res = await api(`/creatives?job_id=${job.id}`);
        const list = res.creatives || [];
        setCreatives(list);

        // Backend hat einen aktuellen Fehler gemeldet (nach Generierungs-Start aufgetreten)?
        const err = res.last_generation_error;
        if (err && err.ts > startedAt) {
          stopPolling();
          setGenerating(false);
          setExpected(0);
          setGenerateError(err.friendly || err.error || 'Bildgenerierung fehlgeschlagen.');
          // Server-Marker leeren damit nächster Run wieder sauber startet
          api('/creatives/clear-error', { method: 'POST', body: { job_id: job.id } }).catch(() => {});
          return;
        }

        const have = list.length - baselineCount;
        if (have >= expectedNew) {
          stopPolling(); setGenerating(false); setExpected(0); setGenerateError(''); return;
        }
      } catch (err) {
        console.warn('[poll]', err.message);
      }

      // Adaptives Intervall (Backoff)
      const elapsedMin = (Date.now() - startedAt) / 60_000;
      const delay = elapsedMin > 15 ? 30_000
                  : elapsedMin > 5  ? 15_000
                  : 4_000;
      pollRef.current = setTimeout(tick, delay);
    }
    pollRef.current = setTimeout(tick, 4_000);
  }
  useEffect(() => () => stopPolling(), []);

  /* ───── Generate ───── */
  async function onGenerate() {
    setGenerateError('');
    if (mode === 'ki' && !motiv) {
      setGenerateError('Bitte ein Motiv wählen oder eigenes eintippen.');
      return;
    }
    if (mode === 'foto' && !fotoId) {
      setGenerateError('Bitte ein Foto auswählen oder neu hochladen.');
      return;
    }
    if (mode === 'overlay' && !spruch.trim()) {
      setGenerateError('Für den Overlay-Modus brauchst du einen Hook/Spruch.');
      return;
    }
    setGenerating(true);
    const baseline = creatives.length;
    try {
      const trimmedSpruch = spruch.trim() || undefined;
      const ci = { ci_farben_strikt: ciStrikt, text_stil: ciStrikt ? textStil : undefined };
      const body = mode === 'ki'
        ? { job_id: job.id, mode, motiv, varianten, formats: genFormats, personenfoto_id: personId || undefined, spruch: trimmedSpruch, stilvorlage_id: stilvorlageId || undefined, logo_auf_kleidung: logoAufKleidungGen, logo_kleidung_modus: logoKleidungModusGen, ...ci }
        : mode === 'foto'
        ? { job_id: job.id, mode, varianten, formats: genFormats, foto_id: fotoId, spruch: trimmedSpruch, stilvorlage_id: stilvorlageId || undefined, logo_auf_kleidung: logoAufKleidungGen, logo_kleidung_modus: logoKleidungModusGen, ...ci }
        : { job_id: job.id, mode: 'overlay', varianten, formats: genFormats, spruch: trimmedSpruch, benefits: Array.isArray(job.benefits) ? job.benefits.filter(Boolean) : [] };
      const res = await api('/creatives/generate', { method: 'POST', body });
      window.dispatchEvent(new Event('lauf-gestartet'));
      const exp = res.expected || varianten * (genFormats.length || 2);
      setExpected(exp);
      startPolling(baseline, exp);
      // Persistenter Banner über JobView-Context (übersteht Tab-Wechsel)
      startCreatives?.(exp);
    } catch (err) {
      setGenerateError(err.message);
      setGenerating(false);
    }
  }

  async function onArchive(id) {
    if (!confirm('Creative archivieren? Das Bild verschwindet aus der Galerie, bleibt aber im Archiv wiederherstellbar.')) return;
    try {
      await api(`/creatives/${id}/archivieren`, { method: 'POST' });
      setCreatives(prev => prev.filter(c => c.id !== id));
    } catch (err) { alert(`Archivieren fehlgeschlagen: ${err.message}`); }
  }
  async function onRestore(id) {
    try {
      await api(`/creatives/${id}/wiederherstellen`, { method: 'POST' });
      setCreatives(prev => prev.filter(c => c.id !== id));
    } catch (err) { alert(`Wiederherstellen fehlgeschlagen: ${err.message}`); }
  }
  async function onDeleteForever(id) {
    if (!confirm('Endgültig LÖSCHEN? Das Bild wird aus Storage und Datenbank entfernt und kann nicht mehr wiederhergestellt werden.')) return;
    try {
      await api(`/creatives/${id}`, { method: 'DELETE' });
      setCreatives(prev => prev.filter(c => c.id !== id));
    } catch (err) { alert(`Löschen fehlgeschlagen: ${err.message}`); }
  }

  function openRework(creative) { setReworkTarget(creative); setReworkMotiv(motiv || ''); }
  function openEdit(creative, wunsch = '') { setEditInitialWunsch(wunsch); setEditTarget(creative); }
  function cancelRework() {
    // Laufenden Request abbrechen + UI zurücksetzen
    if (reworkAbortRef.current) {
      reworkAbortRef.current.abort();
      reworkAbortRef.current = null;
    }
    setReworkBusy(false);
    setReworkTarget(null);
    setReworkMotiv('');
  }
  async function submitRework() {
    if (!reworkMotiv.trim()) return;
    setReworkBusy(true);
    const controller = new AbortController();
    reworkAbortRef.current = controller;
    try {
      const res = await api(`/creatives/${reworkTarget.id}/regenerate`, {
        method: 'POST',
        body: { mode: 'ki', motiv: reworkMotiv.trim(), personenfoto_id: personId || undefined },
        signal: controller.signal,
      });
      setCreatives(prev => [res.creative, ...prev.filter(c => c.id !== reworkTarget.id)]);
      setReworkTarget(null);
      setReworkMotiv('');
    } catch (err) {
      if (err.name !== 'AbortError') alert(err.message);
    } finally {
      reworkAbortRef.current = null;
      setReworkBusy(false);
    }
  }

  const aktiveAuswahlId = mode === 'ki' ? personId : fotoId;

  return (
    <div className="creatives-page">
      {/* ───────── Logo-Status ───────── */}
      <div className={`logo-banner ${kunde?.logo_url ? 'has-logo' : 'no-logo'}`}>
        <div className="logo-banner-preview">
          {kunde?.logo_url
            ? <img src={kunde.logo_url} alt="Logo" />
            : <span>?</span>}
        </div>
        <div className="logo-banner-text">
          {kunde?.logo_url ? (
            <>
              <strong>Logo ist hinterlegt.</strong>
              <span>Wird beim Generieren oben rechts ins Creative eingebaut.</span>
            </>
          ) : (
            <>
              <strong>Noch kein Logo hinterlegt.</strong>
              <span>Logo verbessert die Marken-Wiedererkennung im Creative deutlich.</span>
            </>
          )}
        </div>
        <div className="logo-banner-actions">
          <input
            ref={logoInputRef}
            type="file"
            accept="image/png,image/jpeg,image/svg+xml,image/webp"
            style={{ display: 'none' }}
            onChange={onLogoChange}
          />
          <button className="btn-ghost btn-sm" onClick={() => logoInputRef.current?.click()} disabled={logoUploading}>
            {logoUploading ? 'Lade hoch…' : (kunde?.logo_url ? 'Logo ersetzen' : 'Logo hochladen')}
          </button>
          {kunde?.logo_url && (
            <button
              className="btn-ghost btn-sm"
              onClick={async () => {
                try {
                  const originalName = decodeURIComponent(kunde.logo_url.split('/').pop() || '').split('?')[0];
                  const ext = (originalName.match(/\.[a-zA-Z0-9]+$/) || ['.png'])[0];
                  const slug = (kunde.firmenname || 'logo').toString().normalize('NFKD')
                    .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'logo';
                  await downloadFromUrl(kunde.logo_url, `${slug}-logo${ext}`);
                } catch (err) { alert('Download fehlgeschlagen: ' + err.message); }
              }}
              title="Logo in Originalqualität herunterladen"
            >⬇ Download</button>
          )}
        </div>
      </div>

      {/* ───────── Modus-Toggle ───────── */}
      {kunde?.keine_ki_bilder && (
        <div style={{ padding: '10px 14px', background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 8, marginBottom: 12, fontSize: 13, color: '#78350f' }}>
          ⚠️ <strong>{kunde.firmenname}</strong> möchte keine KI-Bilder — bitte nur Overlays oder eigene Fotos verwenden.
        </div>
      )}
      <div className="mode-cards">
        <button
          type="button"
          className={`mode-card ${mode === 'ki' ? 'is-active' : ''} ${kunde?.keine_ki_bilder ? 'is-disabled' : ''}`}
          onClick={() => {
            if (kunde?.keine_ki_bilder && !confirm(`${kunde.firmenname} hat KI-Bilder ausgeschlossen. Trotzdem KI-Modus wählen?`)) return;
            setMode('ki');
          }}
          style={kunde?.keine_ki_bilder ? { opacity: 0.55 } : undefined}
        >
          <div className="mode-card-title">KI-Bild generieren</div>
          <div className="mode-card-desc">
            Komplett neue Szene mit gpt-image-2. Optional Personenfoto als Vorlage — die Person erscheint dann in der KI-Szene.
          </div>
        </button>
        <button
          type="button"
          className={`mode-card ${mode === 'foto' ? 'is-active' : ''}`}
          onClick={() => setMode('foto')}
        >
          <div className="mode-card-title">Eigenes Foto verwenden</div>
          <div className="mode-card-desc">
            Echtes Foto bleibt unverändert als Hintergrund. Logo, Spruch und Benefits werden professionell als Overlay hinzugefügt.
          </div>
        </button>
        <button
          type="button"
          className={`mode-card ${mode === 'overlay' ? 'is-active' : ''}`}
          onClick={() => setMode('overlay')}
          title="Für Kunden ohne KI-Bild-Freigabe — transparentes PNG zum Drüberlegen in Canva"
        >
          <div className="mode-card-title">📐 Nur Overlay (ohne KI)</div>
          <div className="mode-card-desc">
            Transparentes PNG mit Hook, Job-Block, Benefits und Logo. In Canva über ein eigenes Foto legen — kein Bild geht durch die KI.
          </div>
        </button>
        <button
          type="button"
          className={`mode-card ${mode === 'layout' ? 'is-active' : ''}`}
          onClick={() => setMode('layout')}
          title="Feste Kompositionen exakt nachgebaut — nur gewählte Daten, keine KI-Freiheiten."
        >
          <div className="mode-card-title">🎯 Layout-Vorlage (fix)</div>
          <div className="mode-card-desc">
            Deterministisches Rendering von Vorlage A/B. Nur dein Foto, Spruch, Stellentitel &amp; Logo — nichts wird ergänzt. Freisteller optional.
          </div>
        </button>
      </div>

      {/* ───────── Motiv-Sektion (nur Modus KI) ───────── */}
      {mode === 'ki' && (
        <section className="card-form motiv-section">
          <div className="motiv-head">
            <div>
              <div className="form-section-title" style={{ marginBottom: 4 }}>Motiv-Vorschläge</div>
              <div className="motiv-sub">
                Basierend auf <strong>{job.stelle || 'der Stelle'}</strong>{job.region ? ` (${job.region})` : ''}.
              </div>
            </div>
            <button className="btn-ghost" onClick={reloadVorschlaege} disabled={loadingVorschlaege}>
              {loadingVorschlaege ? 'Lade…' : 'Neu vorschlagen'}
            </button>
          </div>

          {loadingVorschlaege && vorschlaege.length === 0 && (
            <div className="motiv-skeleton"><div /><div /><div /></div>
          )}

          {vorschlaege.length > 0 && (
            <div className="motiv-grid">
              {vorschlaege.map((m, i) => (
                <button
                  key={i} type="button"
                  className={`motiv-card ${auswahl === m ? 'is-active' : ''}`}
                  onClick={() => { setAuswahl(m); setEigenes(''); }}
                >
                  <span className="motiv-num">Vorschlag {i + 1}</span>
                  <span className="motiv-text">{m}</span>
                </button>
              ))}
            </div>
          )}

          <label className="field field-full" style={{ marginTop: 16 }}>
            <span>Eigenes Motiv (überschreibt Auswahl)</span>
            <textarea
              rows={2}
              placeholder="z.B. Servicetechniker installiert moderne Wärmepumpe in einer aufgeräumten Werkstatt, gedämpftes Morgenlicht…"
              value={eigenes}
              onChange={e => { setEigenes(e.target.value); if (e.target.value) setAuswahl(''); }}
            />
          </label>
        </section>
      )}

      {/* ───────── Spruch / Headline (beide Modi) ───────── */}
      <section className="card-form spruch-section" style={{ marginTop: 18 }}>
        <div className="motiv-head">
          <div>
            <div className="form-section-title" style={{ marginBottom: 4 }}>Spruch / Headline auf dem Creative</div>
            <div className="motiv-sub">
              Wähle einen Vorschlag oder schreibe deinen eigenen — landet als <strong>Haupt-Headline</strong> im Bild.
            </div>
          </div>
          <button className="btn-ghost btn-sm" onClick={() => reloadSpruchVorschlaege(false)} disabled={loadingSprueche}>
            {loadingSprueche ? 'Lade…' : '🔄 Neue Vorschläge'}
          </button>
        </div>

        {/* Vision-Block: nur sichtbar wenn ein Bild ausgewählt ist */}
        {aktivesBildUrl && (
          <div className="vision-block">
            <div className="vision-block-head">
              <img src={aktivesBildUrl} alt="" className="vision-thumb" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                  ✨ Sprüche zum {mode === 'foto' ? 'Hintergrund-Foto' : 'Personen-Foto'} generieren
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                  Die KI schaut sich das Bild an und schlägt passende Headlines vor.
                </div>
              </div>
            </div>
            <label className="field field-full" style={{ marginTop: 10 }}>
              <span>Kontext zum Bild (optional)</span>
              <input
                type="text"
                placeholder='z.B. "Das sind die zwei Chefs, die rumblödeln" oder "Unser dienstältester Monteur"'
                value={kontextHinweis}
                onChange={e => setKontextHinweis(e.target.value)}
                maxLength={200}
              />
            </label>
            <button
              type="button"
              className="btn-primary btn-sm"
              onClick={() => reloadSpruchVorschlaege(true)}
              disabled={loadingSprueche}
              style={{ marginTop: 10 }}
            >
              {loadingSprueche ? 'Analysiere Bild…' : '✨ Sprüche zum Bild vorschlagen'}
            </button>
          </div>
        )}

        {loadingSprueche && spruchVorschlaege.length === 0 && (
          <div className="motiv-skeleton"><div /><div /><div /><div /></div>
        )}

        {spruchVorschlaege.length > 0 && (
          <>
            {spruechAusBild && (
              <div style={{ fontSize: 11, color: 'var(--ink-3)', margin: '12px 0 6px', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ padding: '2px 8px', background: 'rgba(232,255,61,0.25)', borderRadius: 100, fontWeight: 700, letterSpacing: 0.05, textTransform: 'uppercase', fontSize: 9.5 }}>
                  📷 Aus Bild
                </span>
                <span>Diese Vorschläge basieren auf der Bildanalyse</span>
              </div>
            )}
            {groupSprueche(spruchVorschlaege).map(([kat, items]) => (
              <div key={kat} style={{ marginTop: 10 }}>
                {kat && (
                  <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.06, textTransform: 'uppercase', color: 'var(--ink-3)', margin: '0 0 6px' }}>
                    {kat}
                  </div>
                )}
                <div className="spruch-grid">
                  {items.map((s, i) => {
                    const txt = spruchText(s);
                    return (
                      <button
                        key={i}
                        type="button"
                        className={`spruch-card ${spruch === txt ? 'is-active' : ''}`}
                        onClick={() => setSpruch(txt)}
                      >{txt}</button>
                    );
                  })}
                </div>
              </div>
            ))}
          </>
        )}

        <label className="field field-full" style={{ marginTop: 14 }}>
          <span>Finaler Spruch (frei editierbar)</span>
          <input
            type="text"
            placeholder='z.B. „Hände, die was bewegen." oder leer lassen für KI-erfundenen Spruch'
            value={spruch}
            onChange={e => { setSpruch(e.target.value); setVerbessertVarianten([]); }}
            maxLength={80}
          />
        </label>

        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={verbessereDenSpruch}
            disabled={verbessernBusy || !spruch.trim()}
          >
            {verbessernBusy ? 'Verbessere…' : '✨ Mit KI verbessern'}
          </button>
          {spruch && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => { setSpruch(''); setVerbessertVarianten([]); }}>
              Leeren
            </button>
          )}
        </div>

        {verbessertVarianten.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <div className="form-section-title" style={{ fontSize: 11, color: 'var(--ink-3)', marginBottom: 6 }}>
              ✨ Verbesserte Varianten — klick zum Übernehmen
            </div>
            <div className="spruch-grid">
              {verbessertVarianten.map((v, i) => (
                <button
                  key={i}
                  type="button"
                  className="spruch-card spruch-card-verbessert"
                  onClick={() => { setSpruch(v); setVerbessertVarianten([]); }}
                >{v}</button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* ───────── Personen-/Referenzfoto-Sektion ─────────
          Auch im Overlay-Modus sichtbar: Kunden mit "keine KI-Bilder" landen
          automatisch hier — sie sollen die hochgeladenen Referenzfotos trotzdem
          sehen (als Vorlage fürs Canva-Overlay), nicht ins Leere blicken. */}
      <section className="card-form" style={{ marginTop: 18 }}>
        <div className="form-section-title" style={{ marginBottom: 4 }}>
          {mode === 'ki' ? 'Personen-Referenz (optional)'
            : mode === 'foto' ? 'Hintergrund-Foto auswählen'
            : mode === 'layout' ? 'Foto für die Vorlage auswählen'
            : 'Referenzfotos des Kunden'}
        </div>
        <p className="pane-hint" style={{ margin: '0 0 12px' }}>
          {mode === 'ki'
            ? 'Foto eines echten Mitarbeiters / der Geschäftsführung. Die KI baut diese Person in die generierte Szene ein.'
            : mode === 'foto'
            ? 'Foto auswählen, das als unveränderter Hintergrund verwendet wird.'
            : mode === 'layout'
            ? 'Foto auswählen: dient als abgedunkelter Hintergrund und (mit Freisteller) als freigestellte Person in der Vorlage.'
            : 'Die vom Kunden hochgeladenen Fotos. Im Overlay-Modus legst du das transparente Overlay in Canva über eines dieser Fotos.'}
        </p>
        {gesperrteAnzahl > 0 && (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12, color: 'var(--ink-3)', margin: '0 0 12px', cursor: 'pointer' }}>
            <input type="checkbox" checked={gesperrteZeigen} onChange={e => setGesperrteZeigen(e.target.checked)} />
            {gesperrteAnzahl} vom Kunden gesperrte{gesperrteAnzahl === 1 ? 's' : ''} Foto{gesperrteAnzahl === 1 ? '' : 's'} anzeigen
          </label>
        )}

        <div className="ref-grid">
          {mode === 'ki' && (
            <button
              type="button"
              className={`ref-card ref-card-none ${personId === null ? 'is-active' : ''}`}
              onClick={() => setPersonId(null)}
            >
              <span>Ohne Person<br/><small>(KI generiert)</small></span>
            </button>
          )}
          {sichtbarePersonen.map((r, i) => {
            const selected = mode !== 'overlay' && aktiveAuswahlId === r.id;
            const istVerbessert = !!r.verbessert_von;
            const gesperrt = istGesperrt(r);
            return (
              <button
                key={r.id}
                type="button"
                className={`ref-card has-img ${selected ? 'is-active' : ''}`}
                style={gesperrt ? { opacity: 0.6 } : undefined}
                onClick={() => (mode === 'overlay' || gesperrt) ? setRefLightboxIndex(i) : (mode === 'ki' ? setPersonId(r.id) : setFotoId(r.id))}
                title={gesperrt ? (r.kunde_kommentar ? `Vom Kunden gesperrt: ${r.kunde_kommentar}` : 'Vom Kunden gesperrt') : (r.beschreibung || 'Person')}
              >
                <img src={r.bild_url} alt="" />
                <FreigabeBadge r={r} />
                <button
                  type="button"
                  className="ref-zoom"
                  title="In voller Größe ansehen"
                  onClick={e => { e.stopPropagation(); setRefLightboxIndex(i); }}
                >🔍</button>
                {r.uploaded_via === 'kunde' && <span className="ref-badge">Kunde</span>}
                {istVerbessert && (
                  <span className="ref-badge" style={{ background: '#7c3aed', color: '#fff', top: 4, right: 4, left: 'auto' }}
                    title={`Verbessert: ${r.verbesserung_preset}`}>✨</span>
                )}
                <button
                  type="button"
                  className="ref-del"
                  title="Löschen"
                  onClick={e => { e.stopPropagation(); deletePerson(r.id); }}
                >×</button>
                {!istVerbessert && !kunde?.keine_ki_bilder && !gesperrt && (
                  <button
                    type="button"
                    title="Foto mit KI verbessern (Qualität, Setting, Hintergrund, Perspektive)"
                    onClick={e => { e.stopPropagation(); setVerbessernFoto(r); }}
                    style={{
                      position: 'absolute', bottom: 4, right: 4,
                      background: '#0a0a0a', color: '#d4ff00', border: 'none',
                      padding: '3px 8px', borderRadius: 6, fontSize: 10, fontWeight: 700,
                      cursor: 'pointer', letterSpacing: 0.03, textTransform: 'uppercase',
                    }}>✨ Verbessern</button>
                )}
                {(() => {
                  const animGrund = gesperrt ? 'Vom Kunden gesperrt'
                    : kunde?.keine_ki_bilder ? 'KI-Bilder für diesen Kunden deaktiviert'
                    : r.ki_verarbeitung_erlaubt === false ? 'KI-Verarbeitung für dieses Foto nicht erlaubt'
                    : null;
                  const erlaubt = !animGrund;
                  return (
                    <button
                      type="button"
                      disabled={!erlaubt}
                      title={erlaubt ? 'Aus diesem Foto eine animierte Variante (Video) erzeugen' : `Animieren gesperrt: ${animGrund}`}
                      onClick={e => { e.stopPropagation(); if (erlaubt) setAnimierenFoto(r); }}
                      style={{
                        position: 'absolute', bottom: 4, left: 4,
                        background: erlaubt ? '#0a0a0a' : '#9a9a9a', color: erlaubt ? '#8ad4ff' : '#efefef',
                        border: 'none', padding: '3px 8px', borderRadius: 6, fontSize: 10, fontWeight: 700,
                        cursor: erlaubt ? 'pointer' : 'not-allowed', opacity: erlaubt ? 1 : 0.8,
                        letterSpacing: 0.03, textTransform: 'uppercase',
                      }}>🎬 Animieren</button>
                  );
                })()}
                <div className="ref-caption">
                  {r.beschreibung || <em style={{ color: 'var(--ink-4)' }}>ohne Beschreibung</em>}
                </div>
              </button>
            );
          })}
          <MultiPhotoUpload
            kundeId={kunde?.id}
            onUploaded={(rb) => {
              setPersonen(prev => [rb, ...prev]);
              if (mode === 'ki') setPersonId(rb.id); else setFotoId(rb.id);
            }}
            dropZoneClassName="ref-card ref-card-upload"
            trigger={<span>+ Foto(s) hochladen<br/><small style={{ fontSize: 10, color: 'var(--ink-3)' }}>Mehrere möglich · Drag &amp; Drop</small></span>}
          />
        </div>
      </section>

      {/* ───────── Layout-Vorlage wählen (nur mode='layout') ───────── */}
      {mode === 'layout' && (
        <section className="card-form" style={{ marginTop: 18 }}>
          <div className="form-section-title" style={{ marginBottom: 8 }}>Vorlage wählen</div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            {LAYOUT_VORLAGEN_META.map(v => {
              const aktiv = layoutVorlage === v.id;
              return (
                <button key={v.id} type="button" onClick={() => setLayoutVorlage(v.id)}
                  style={{ flex: '0 0 220px', textAlign: 'left', cursor: 'pointer', padding: 10, borderRadius: 10,
                    border: aktiv ? '2px solid #16a34a' : '1px solid var(--line, #ddd)', background: aktiv ? '#f0fdf4' : '#fff' }}>
                  {/* Mini-Schema-Thumbnail */}
                  <div style={{ position: 'relative', aspectRatio: '1/1', width: '100%', borderRadius: 6, overflow: 'hidden',
                    background: 'linear-gradient(160deg,#1b1b1f,#0a0a0c)', marginBottom: 8 }}>
                    {v.id === 'A' ? (
                      <>
                        <div style={{ position: 'absolute', top: '10%', left: '8%', width: '60%', height: 12, background: '#e2001a', borderRadius: 3 }} />
                        <div style={{ position: 'absolute', top: '17%', left: '14%', width: '46%', height: 12, background: '#e2001a', borderRadius: 3 }} />
                        <div style={{ position: 'absolute', top: '30%', left: '8%', width: '80%', height: 26, background: 'rgba(226,0,26,0.85)', borderRadius: 4, boxShadow: '0 0 10px #e2001a' }} />
                        <div style={{ position: 'absolute', bottom: '4%', left: '50%', transform: 'translateX(-50%)', width: '46%', height: '42%', background: 'rgba(255,255,255,0.22)', borderRadius: '40% 40% 0 0' }} />
                        <div style={{ position: 'absolute', bottom: '6%', left: '50%', transform: 'translateX(-50%)', width: '26%', height: 8, background: '#fff', borderRadius: 2 }} />
                      </>
                    ) : (
                      <>
                        <div style={{ position: 'absolute', top: '7%', left: '50%', transform: 'translateX(-50%)', width: '30%', height: 8, background: '#fff', borderRadius: 2 }} />
                        <div style={{ position: 'absolute', bottom: '18%', left: '4%', width: '40%', height: '58%', background: 'rgba(255,255,255,0.22)', borderRadius: '40% 40% 0 0' }} />
                        <div style={{ position: 'absolute', top: '28%', right: '6%', width: '44%', height: 10, background: '#fff', borderRadius: 2 }} />
                        <div style={{ position: 'absolute', top: '36%', right: '6%', width: '34%', height: 10, background: '#e2001a', borderRadius: 2 }} />
                        <div style={{ position: 'absolute', top: '44%', right: '6%', width: '40%', height: 10, background: '#fff', borderRadius: 2 }} />
                        <div style={{ position: 'absolute', bottom: '6%', left: '50%', transform: 'translateX(-50%)', width: '70%', height: 20, background: 'rgba(255,255,255,0.9)', borderRadius: 3, boxShadow: '0 0 10px rgba(255,255,255,0.5)' }} />
                      </>
                    )}
                  </div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>Vorlage {v.id}</div>
                  <div style={{ fontSize: 12, color: 'var(--ink-3, #666)', marginTop: 2 }}>{v.name}</div>
                  <div style={{ fontSize: 11, color: 'var(--ink-4, #999)', marginTop: 4, lineHeight: 1.35 }}>{v.hint}</div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* ───────── Stil-Auswahl (Vorlagen) ───────── */}
      {mode !== 'overlay' && mode !== 'layout' && stilvorlagen.length > 0 && (
        <section className="card-form" style={{ marginTop: 18 }}>
          <div className="form-section-title" style={{ marginBottom: 8 }}>Stil-Vorlage</div>
          <div style={{ display: 'flex', gap: 10, overflowX: 'auto', padding: '4px 2px 8px' }}>
            {stilvorlagen.map((v, i) => {
              const aktiv = stilvorlageId === v.id;
              return (
                <div
                  key={v.id}
                  onClick={() => setStilvorlageId(v.id)}
                  title={v.beschreibung || v.name}
                  style={{
                    position: 'relative',
                    flex: '0 0 180px',
                    border: aktiv ? '2px solid var(--accent, #16a34a)' : '1px solid var(--line)',
                    borderRadius: 10,
                    background: aktiv ? '#f0fdf4' : '#fff',
                    padding: 0, cursor: 'pointer',
                    textAlign: 'left', overflow: 'hidden',
                    display: 'flex', flexDirection: 'column',
                  }}
                >
                  <div style={{
                    aspectRatio: '1/1', background: '#f4f3f0', position: 'relative',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    color: '#9a9994', fontSize: 32,
                  }}>
                    {v.vorschau_url
                      ? <img src={v.vorschau_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      : '🎨'}
                    {v.vorschau_url && (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setStilLightboxIndex(i); }}
                        title="Vorschau in Groß-Ansicht öffnen"
                        style={{
                          position: 'absolute', top: 6, right: 6,
                          background: 'rgba(0,0,0,0.65)', color: '#fff',
                          border: 'none', borderRadius: 100, cursor: 'pointer',
                          width: 28, height: 28, display: 'flex', alignItems: 'center',
                          justifyContent: 'center', fontSize: 14,
                        }}
                      >🔍</button>
                    )}
                  </div>
                  <div style={{ padding: '8px 10px' }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{v.name}</div>
                    {v.beschreibung && (
                      <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 3, lineHeight: 1.35, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                        {v.beschreibung}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* ───────── Generate-Bar ───────── */}
      <section className="card-form" style={{ marginTop: 18 }}>
        <div className="generate-row" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}>
          {mode !== 'layout' && (
            <div className="field" style={{ flex: '0 0 auto' }}>
              <span>Formate</span>
              <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                {[['quadrat', '1:1'], ['feed', '4:5'], ['story', '9:16']].map(([key, label]) => (
                  <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 13, cursor: 'pointer', padding: '5px 10px', borderRadius: 8, border: genFormats.includes(key) ? '1.5px solid #16a34a' : '1px solid var(--line, #ddd)', background: genFormats.includes(key) ? '#f0fdf4' : '#fff' }}>
                    <input type="checkbox" checked={genFormats.includes(key)} onChange={() => toggleGenFormat(key)} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          )}
          {mode !== 'layout' && (
            <label className="field" style={{ flex: '0 0 140px' }}>
              <span>Varianten</span>
              <select value={varianten} onChange={e => setVarianten(Number(e.target.value))}>
                <option value={1}>1 (= {genFormats.length} Bilder)</option>
                <option value={2}>2 (= {genFormats.length * 2} Bilder)</option>
                <option value={3}>3 (= {genFormats.length * 3} Bilder)</option>
              </select>
            </label>
          )}
          {mode !== 'overlay' && mode !== 'layout' && kunde?.logo_url && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '0 0 auto' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}
                title="Das echte Logo wird der KI mitgegeben und aufs Shirt/die Arbeitskleidung eingearbeitet. Das Eck-Logo oben bleibt unberührt.">
                <input type="checkbox" checked={logoAufKleidungGen} onChange={e => setLogoAufKleidungGen(e.target.checked)} />
                🏷️ Logo auf Kleidung
              </label>
              {logoAufKleidungGen && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginLeft: 22, fontSize: 12 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input type="radio" name="logoModusGen" checked={logoKleidungModusGen === 'voll'} onChange={() => setLogoKleidungModusGen('voll')} />
                    Komplettes Logo mit Schriftzug
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input type="radio" name="logoModusGen" checked={logoKleidungModusGen === 'icon'} onChange={() => setLogoKleidungModusGen('icon')} />
                    Nur Bildzeichen/Icon (dezent)
                  </label>
                  <span style={{ color: 'var(--ink-4)', maxWidth: 320 }}>
                    Bei sehr kleiner Platzierung kann feiner Schriftzug unleserlich werden — dann das Logo größer platzieren lassen (z.&nbsp;B. Brust statt Mini-Stick).
                  </span>
                </div>
              )}
            </div>
          )}
          {mode !== 'overlay' && mode !== 'layout' && (
            <div style={{ flex: '1 1 100%', marginTop: 6, paddingTop: 12, borderTop: '1px dashed var(--line,#e5e5e5)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', fontWeight: 600 }}
                title="Markenfarbige Schriftzüge exakt per Overlay (nie KI); KI malt ein neutrales, textfreies Motiv.">
                <input type="checkbox" checked={ciStrikt} onChange={e => setCiStrikt(e.target.checked)} />
                🎯 Strikte CI-Farben {kunde?.ci_farben_strikt && <span style={{ fontSize: 11, color: 'var(--ink-4,#999)', fontWeight: 400 }}>(Kunden-Standard)</span>}
              </label>
              {ciStrikt && (
                <div style={{ marginTop: 10 }}>
                  {/* CI-Swatch-Leiste */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, marginBottom: 10 }}>
                    <span style={{ color: 'var(--ink-3,#666)' }}>CI-Farben:</span>
                    {['primaer', 'sekundaer', 'akzent'].map(k => kunde?.farben?.[k] ? (
                      <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span className="swatch-box" style={{ background: kunde.farben[k], width: 18, height: 18 }} />
                        <code style={{ fontSize: 11 }}>{kunde.farben[k]}</code>
                      </span>
                    ) : null)}
                    {kunde?.farben_verifiziert
                      ? <span style={{ color: '#15803d', fontWeight: 700 }}>— verifiziert ✓</span>
                      : <span style={{ color: '#a16207' }}>— nicht verifiziert</span>}
                    {!kunde?.farben?.primaer && <span style={{ color: '#c2410c' }}>⚠ keine Markenfarbe hinterlegt</span>}
                  </div>
                  {/* Typo-Stil-Presets mit Mini-Thumbnails */}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {(textStile.length ? textStile : [{ id: 'clean', name: 'Clean Bold' }, { id: 'neon', name: 'Neon-Glow' }, { id: 'balken', name: 'Balken' }, { id: 'outline', name: 'Outline' }]).map(s => {
                      const acc = kunde?.farben?.primaer || '#005fa9';
                      const aktiv = textStil === s.id;
                      const thumb = s.id === 'neon' ? { color: acc, textShadow: `0 0 6px ${acc},0 0 14px ${acc}` }
                        : s.id === 'balken' ? { color: '#fff', background: acc, padding: '2px 8px', borderRadius: 4 }
                        : s.id === 'outline' ? { color: acc, WebkitTextStroke: '1px #fff', textShadow: '2px 2px 0 rgba(0,0,0,.5)' }
                        : { color: acc, textShadow: '0 2px 6px rgba(0,0,0,.4)' };
                      return (
                        <button key={s.id} type="button" onClick={() => setTextStil(s.id)}
                          title={s.beschreibung || s.name}
                          style={{ cursor: 'pointer', border: aktiv ? '2px solid #16a34a' : '1px solid var(--line,#ddd)', borderRadius: 8, padding: '8px 10px', background: '#111', minWidth: 96, textAlign: 'center' }}>
                          <div style={{ fontWeight: 900, fontSize: 22, lineHeight: 1, textTransform: 'uppercase', ...thumb }}>Aa</div>
                          <div style={{ fontSize: 11, color: '#ddd', marginTop: 6 }}>{s.name}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
          <div className="generate-actions">
            <div className="generate-hint">
              {mode === 'layout'
                ? 'Deterministisch — Vorschau öffnen, Slots prüfen, dann 1:1 + 9:16 rendern.'
                : 'Läuft im Hintergrund — Bilder erscheinen automatisch in der Galerie. Pro Bild ~30-90 Sekunden.'}
            </div>
            {mode === 'layout' ? (
              <button
                className="btn-primary"
                onClick={() => { setGenerateError(''); setShowLayoutModal(true); }}
                disabled={!fotoId || !spruch.trim()}
                title={!fotoId ? 'Bitte ein Foto auswählen' : !spruch.trim() ? 'Bitte einen Spruch/Hook wählen' : ''}
              >
                Vorlage {layoutVorlage} konfigurieren &amp; rendern
              </button>
            ) : (
              <button
                className="btn-primary"
                onClick={onGenerate}
                disabled={generating || (mode === 'ki' ? !motiv : mode === 'foto' ? !fotoId : !spruch.trim())}
              >
                {generating
                  ? (mode === 'overlay' ? `Rendere ${expected} Overlays…` : `Generiere ${expected} Bilder…`)
                  : (mode === 'overlay' ? 'Overlays rendern' : 'Creatives generieren')}
              </button>
            )}
          </div>
        </div>
        {generateError && <div className="alert alert-error" style={{ marginTop: 12 }}>{generateError}</div>}
      </section>

      {/* ───────── Galerie ───────── */}
      <section style={{ marginTop: 24 }}>
        <div className="section-head">
          <div>
            <h2 className="section-title">{showArchived ? 'Archiv' : 'Galerie'}</h2>
            <p className="section-sub">
              {sichtbar.length} {showArchived ? 'archivierte' : 'aktive'} Creative{sichtbar.length === 1 ? '' : 's'} für dieses Projekt{sprachFilter !== 'alle' && sprachen.length > 1 ? ` (${SPRACH_NAME[sprachFilter] || sprachFilter})` : ''}.
            </p>
            {(sprachen.length > 1 || sprachFilter !== 'de') && (
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                {[...new Set(['de', ...sprachen])].concat('alle').map(sp => (
                  <button key={sp} className={`btn-ghost btn-sm ${sprachFilter === sp ? 'is-active' : ''}`} onClick={() => setSprachFilter(sp)}>
                    {sp === 'alle' ? 'Alle' : `${SPRACH_NAME[sp] || sp} (${creatives.filter(c => (c.sprache || 'de') === sp).length})`}
                  </button>
                ))}
              </div>
            )}
            {/* Ziel-Funnel je Sprachfassung (nicht für DE — der ist der Standard-Funnel). */}
            {!showArchived && (sprachFilter === 'alle' ? sprachen.filter(sp => sp !== 'de') : (sprachFilter !== 'de' ? [sprachFilter] : []))
              .map(sp => <ZielFunnelHinweis key={sp} sprache={sp} funnels={funnelListe} agentur={kunde?.agentur} />)}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              className="btn-ghost btn-sm"
              onClick={async () => {
                if (!confirm('Creative-Auftrag jetzt an Laura + info@nowagwirth.de schicken?\n\nDie Mail enthält Kunde, Stelle, Briefing (Benefits, USP), Foto-Status und den Link zum Creatives-Tab.')) return;
                try {
                  await api(`/jobs/${job.id}/send-creative-auftrag`, { method: 'POST' });
                  alert('✓ Creative-Auftrag verschickt.');
                } catch (err) { alert('Fehler: ' + err.message); }
              }}
              title="Reiche Team-Mail mit Briefing an laura.mueller + info@nowagwirth.de"
            >
              📧 Creative-Auftrag an Team senden
            </button>
            <button
              className={`btn-ghost btn-sm ${showArchived ? 'is-active' : ''}`}
              onClick={() => setShowArchived(v => !v)}
              title="Archivierte Creatives anzeigen (wiederherstellbar)"
            >
              {showArchived ? '← Zurück zur Galerie' : '📦 Archiv anzeigen'}
            </button>
            {!showArchived && kunde?.logo_url && (
              <button className="btn-ghost btn-sm" onClick={() => setShowLogoRefresh(true)} title="Aktuelles Logo ohne Neu-Generierung auf bestehende Creatives rendern">
                🔄 Logo aktualisieren
              </button>
            )}
            {!showArchived && creatives.some(c => c.format === 'quadrat' && c.typ !== 'video') && (
              <button className="btn-ghost btn-sm" onClick={onDeriveStoriesAlle} disabled={bulkStoryBusy}
                title="Aus allen Feed-Creatives (1:1) eine 9:16-Story ableiten — bereits abgeleitete werden übersprungen">
                {bulkStoryBusy ? 'Starte…' : '📱 Stories aus Feed ableiten'}
              </button>
            )}
            {!showArchived && creatives.some(c => (c.sprache || 'de') === 'de' && c.typ === 'bild') && (
              <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                <select value={zielSprache} onChange={e => setZielSprache(e.target.value)} disabled={!!sprachLauf?.laeuft}
                  style={{ fontSize: 12, padding: '4px 6px', border: '1px solid var(--line, #ececea)', borderRadius: 6, background: '#fff' }}
                  title="Zielsprache">
                  <option value="pl">Polnisch</option>
                </select>
                <button className="btn-ghost btn-sm" onClick={onUebersetzen} disabled={!!sprachLauf?.laeuft}
                  title="Sprachvariante aller deutschen Creatives erzeugen (Originale bleiben unverändert)">
                  {sprachLauf?.laeuft ? `Übersetze… ${sprachLauf.fertig}/${sprachLauf.gesamt}` : '🌐 Übersetzen nach …'}
                </button>
                {sprachLauf?.laeuft && sprachLauf.lauf_id && (
                  <button className="btn-ghost btn-sm" title="Übersetzung abbrechen (wird nicht wieder aufgenommen)"
                    onClick={async () => {
                      if (!confirm(`Übersetzung abbrechen? Stand ${sprachLauf.fertig}/${sprachLauf.gesamt}. Das laufende Bild wird noch fertig, danach startet kein weiteres.`)) return;
                      try { await api(`/laeufe/${sprachLauf.lauf_id}/abbrechen`, { method: 'POST' }); window.dispatchEvent(new Event('lauf-gestartet')); pollSprachLauf(); }
                      catch (err) { alert('Abbrechen fehlgeschlagen: ' + err.message); }
                    }}>✕ Abbrechen</button>
                )}
              </span>
            )}
            {!showArchived && (
              <button className="btn-ghost btn-sm" onClick={() => setShowCreativeUpload(true)} title="Eigene Bilder/Videos hochladen">
                <Icon name="plus" /> Fertiges Creative hochladen
              </button>
            )}
          </div>
        </div>
        {!showArchived && logoVeraltet > 0 && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
            background: '#eef6ff', border: '1px solid #bcdcff', borderRadius: 10,
            padding: '12px 16px', marginBottom: 14,
          }}>
            <span style={{ fontSize: 13, color: '#0b4a80', flex: 1, minWidth: 240 }}>
              🔄 <strong>Das Logo wurde aktualisiert</strong> — {logoVeraltet} Creative{logoVeraltet === 1 ? '' : 's'} verwende{logoVeraltet === 1 ? 't' : 'n'} noch die alte Version.
              Das neue Logo kann ohne Neu-Generierung übernommen werden.
            </span>
            <button className="btn-primary btn-sm" onClick={() => setShowLogoRefresh(true)}>
              Logo auf Creatives aktualisieren
            </button>
          </div>
        )}
        {sprachLauf && !sprachLauf.laeuft && sprachLauf.fehler?.length > 0 && (
          <div className="alert alert-error" style={{ marginBottom: 12 }}>
            Übersetzung: {sprachLauf.fertig}/{sprachLauf.gesamt} fertig, {sprachLauf.fehler.length} fehlgeschlagen — {sprachLauf.fehler[0]?.fehler}
          </div>
        )}
        {loadingGalerie && <div className="card empty">Lade Galerie…</div>}
        {!loadingGalerie && creatives.length === 0 && (
          <div className="card empty">
            <h2>Noch keine Creatives</h2>
            <p>Wähle oben einen Modus und klick auf „Creatives generieren" — oder lade rechts oben fertige Anzeigen hoch.</p>
          </div>
        )}
        {sichtbar.length > 0 && (
          <div className="creative-grid">
            {sichtbar.map((c, i) => (
              <div key={c.id} className={`creative-card format-${c.format}`}>
                <button
                  type="button"
                  className="creative-thumb"
                  onClick={() => c.bild_url && setLightboxIndex(i)}
                  title="Klicken für Vollansicht"
                  aria-label="Vollansicht öffnen"
                >
                  {!c.bild_url ? (
                    c.quelle === 'higgsfield_video' && c.status === 'processing' ? (
                      <div className="creative-thumb-empty" style={{ textAlign: 'center', padding: 10, fontSize: 12, lineHeight: 1.4 }}>
                        🎬 Wird animiert…<br /><small style={{ color: 'var(--ink-4)' }}>1–3 Min, erscheint automatisch</small>
                      </div>
                    ) : c.quelle === 'higgsfield_video' && c.status === 'fehler' ? (
                      <div className="creative-thumb-empty" style={{ textAlign: 'center', padding: 10, fontSize: 12, lineHeight: 1.4, color: '#b91c1c' }}>
                        ⚠️ Animation fehlgeschlagen<br /><small style={{ color: 'var(--ink-4)' }}>{(c.fehler || '').slice(0, 80) || 'Unbekannter Fehler'}</small>
                      </div>
                    ) : (
                      <div className="creative-thumb-empty">kein Bild</div>
                    )
                  ) : c.typ === 'video' ? (
                    <>
                      <video src={c.bild_url} preload="metadata" muted playsInline />
                      <span className="creative-play-icon" aria-hidden>▶</span>
                    </>
                  ) : c.typ === 'overlay' ? (
                    // Schachbrett-Hintergrund macht die Transparenz sofort sichtbar.
                    <div style={{
                      width: '100%', height: '100%',
                      backgroundImage: 'linear-gradient(45deg, #d0d0d0 25%, transparent 25%), linear-gradient(-45deg, #d0d0d0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #d0d0d0 75%), linear-gradient(-45deg, transparent 75%, #d0d0d0 75%)',
                      backgroundSize: '20px 20px',
                      backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0',
                      backgroundColor: '#f5f5f5',
                    }}>
                      <img src={c.bild_url} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                    </div>
                  ) : (
                    <img src={c.bild_url} alt="" loading="lazy" />
                  )}
                  <span className={`format-badge format-${c.format}`}>
                    {c.quelle === 'higgsfield_video' ? (c.format === 'story' ? '9:16' : c.format === 'feed' ? '4:5' : '1:1')
                      : c.typ === 'video' ? 'REEL'
                      : (c.format === 'story' ? '9:16' : c.format === 'feed' ? '4:5' : c.format === 'sonstiges' ? '?' : '1:1')}
                  </span>
                  {c.quelle === 'higgsfield_video' && (
                    <span style={{ position: 'absolute', top: 8, left: 8, background: '#0a0a0a', color: '#8ad4ff', padding: '2px 8px', borderRadius: 6, fontSize: 10, fontWeight: 700, letterSpacing: 0.05, textTransform: 'uppercase' }}
                      title="Enthält KI-bearbeitetes Bildmaterial (animiert)">🤖 KI-bewegt</span>
                  )}
                  {c.typ === 'overlay' && (
                    <span style={{ position: 'absolute', top: 8, left: 8, background: '#0a0a0a', color: '#d4ff00', padding: '2px 8px', borderRadius: 6, fontSize: 10, fontWeight: 700, letterSpacing: 0.05, textTransform: 'uppercase' }}>
                      📐 Overlay
                    </span>
                  )}
                  {c.quelle === 'upload' && (
                    <span className="creative-upload-badge" title="Manuell hochgeladen">⬆ Hochgeladen</span>
                  )}
                  {c.sprache && c.sprache !== 'de' && (
                    <span style={{ position: 'absolute', top: 8, left: 8, background: '#fff', color: '#0a0a0a', border: '1px solid #0a0a0a', padding: '2px 8px', borderRadius: 6, fontSize: 10, fontWeight: 800, letterSpacing: 0.05 }}
                      title="Sprachvariante (Entwurf) — Original bleibt unverändert">🌐 {c.sprache.toUpperCase()}</span>
                  )}
                  {c.sprache && c.sprache !== 'de' && c.render_spec?.hook_warnung && (
                    <span style={{ position: 'absolute', top: 34, left: 8, background: '#fff4d6', color: '#5a4300', border: '1px solid #f0c040', padding: '2px 8px', borderRadius: 6, fontSize: 10, fontWeight: 700 }}
                      title={c.render_spec.hook_warnung}>⚠️ Gesicht verdeckt?</span>
                  )}
                  {(reviewKommentare[`creative_${c.id}`] || '').trim() && (
                    <span className="creative-feedback-badge" title="Kunde hat einen Änderungswunsch hinterlassen">📝 Änderungswunsch</span>
                  )}
                  {c.bild_url && (
                    <button
                      type="button"
                      className="thumb-download"
                      title="Herunterladen"
                      aria-label="Datei herunterladen"
                      onClick={(e) => downloadCreative(c, e)}
                    >
                      <Icon name="download" size={16} />
                    </button>
                  )}
                </button>
                {c.quelle === 'higgsfield_video' && c.status === 'fehler' && (
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    style={{ marginTop: 6 }}
                    disabled={retryBusy.has(c.id)}
                    onClick={() => onAnimateRetry(c)}
                    title="Animation erneut versuchen (nutzt vorhandenes Rohvideo, falls vorhanden — keine neuen Credits)"
                  >{retryBusy.has(c.id) ? 'Starte…' : '↻ Erneut versuchen'}</button>
                )}
                {(() => {
                  const kommentar = (reviewKommentare[`creative_${c.id}`] || '').trim();
                  if (!kommentar) return null;
                  return (
                    <div className="creative-kommentar" title="Kundenkommentar aus Review">
                      <div className="creative-kommentar-head">📝 Änderungswunsch vom Kunden</div>
                      <div className="creative-kommentar-body">{kommentar}</div>
                      {c.typ !== 'video' && c.quelle !== 'upload' && (
                        <button
                          className="btn-ghost btn-sm"
                          style={{ marginTop: 6 }}
                          onClick={() => openEdit(c, kommentar)}
                          title="Kommentartext als gezielten Änderungswunsch übernehmen"
                        >
                          ✏️ Als gezielte Änderung ausführen
                        </button>
                      )}
                    </div>
                  );
                })()}
                {c.parent_id && c.parent_created_at && (
                  <div style={{ fontSize: 11, color: 'var(--ink-4)', padding: '2px 4px' }} title="Aus einer gezielten Änderung entstanden">
                    ↩ ersetzt Version vom {new Date(c.parent_created_at).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' })}
                  </div>
                )}
                {istNeukunden && (
                  <div style={{ padding: '6px 4px', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink-3)', whiteSpace: 'nowrap' }}>Zugehörige Ad-Copy</label>
                    <select
                      value={c.adcopy_id || ''}
                      onChange={e => setCreativeAdcopy(c, e.target.value)}
                      style={{ flex: 1, minWidth: 0, fontSize: 12, padding: '4px 6px', border: '1px solid var(--line, #ececea)', borderRadius: 6, background: '#fff' }}
                    >
                      <option value="">Allgemein (keine)</option>
                      {adcopies.map(a => (
                        <option key={a.id} value={a.id}>{adcopyLabel(a)}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="creative-foot">
                  <span className="creative-date">{new Date(c.created_at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                  <div className="creative-actions">
                    {c.sprache && c.sprache !== 'de' && c.render_spec && (
                      <button className="btn-ghost btn-sm" onClick={() => setUebersetzungTarget(c)} title="Übersetzte Texte bearbeiten und neu rendern">
                        🌐 Übersetzung bearbeiten
                      </button>
                    )}
                    {c.typ !== 'video' && c.quelle !== 'upload' && (c.sprache || 'de') === 'de' && (
                      <>
                        <button className="btn-ghost btn-sm" onClick={() => openEdit(c)} title="Kleiner Eingriff — Motiv bleibt, nur das Gewünschte ändert sich">
                          ✏️ Gezielt ändern
                        </button>
                        <button className="btn-ghost btn-sm" onClick={() => openRework(c)} title="Neues Motiv — komplette Neu-Generierung">
                          🔄 Neu generieren
                        </button>
                      </>
                    )}
                    {c.typ !== 'video' && c.bild_ohne_logo_url && kunde?.logo_url && (
                      <button className="btn-ghost btn-sm" onClick={() => setLogoPosTarget(c)}>Logo anpassen</button>
                    )}
                    {c.typ !== 'video' && c.render_spec && (
                      <button className="btn-ghost btn-sm" onClick={() => setTextPosTarget(c)}
                        title="Textblöcke (Hook, Stellentitel, Badge) verschieben und skalieren">
                        ✍️ Text anpassen
                      </button>
                    )}
                    {!showArchived && c.format === 'quadrat' && c.typ !== 'video' && (
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() => onDeriveStory(c)}
                        disabled={storyBusy.has(c.id)}
                        title="Aus diesem 1:1-Creative eine 9:16-Story ableiten (Motiv wird nach oben/unten erweitert)"
                      >
                        {storyBusy.has(c.id) ? '📱 Story läuft…' : '📱 Story (9:16) ableiten'}
                      </button>
                    )}
                    {!showArchived && c.format === 'quadrat' && c.typ !== 'video' && (
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() => onDeriveFeed(c)}
                        disabled={storyBusy.has(c.id)}
                        title="Aus diesem 1:1-Creative eine 4:5-Feed-Version ableiten (Metas empfohlenes Mobile-Feed-Format)"
                      >
                        {storyBusy.has(c.id) ? '📱 4:5 läuft…' : '📱 Feed (4:5) ableiten'}
                      </button>
                    )}
                    {c.format === 'story' && c.typ !== 'video' && (
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() => onReel(c)}
                        disabled={reelBusy.has(c.id)}
                      >
                        {reelBusy.has(c.id) ? 'Reel läuft…' : 'Reel'}
                      </button>
                    )}
                    {showArchived ? (
                      <>
                        <button className="btn-ghost btn-sm" onClick={() => onRestore(c.id)}>Wiederherstellen</button>
                        <button className="btn-ghost btn-sm btn-danger" onClick={() => onDeleteForever(c.id)}>Endgültig löschen</button>
                      </>
                    ) : (
                      <button className="btn-ghost btn-sm btn-danger" onClick={() => onArchive(c.id)}>Archivieren</button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {lightboxIndex !== null && (
          <Lightbox
            items={sichtbar}
            index={lightboxIndex}
            onClose={() => setLightboxIndex(null)}
            onNavigate={setLightboxIndex}
            filenameFor={buildFilename}
          />
        )}

        {uebersetzungTarget && (
          <UebersetzungModal
            creative={uebersetzungTarget}
            onClose={() => setUebersetzungTarget(null)}
            onSaved={(neu) => setCreatives(prev => prev.map(c => c.id === neu.id ? { ...c, ...neu } : c))}
          />
        )}

        {refLightboxIndex !== null && sichtbarePersonen.length > 0 && (
          <Lightbox
            items={sichtbarePersonen}
            index={Math.max(0, Math.min(refLightboxIndex, sichtbarePersonen.length - 1))}
            onClose={() => setRefLightboxIndex(null)}
            onNavigate={setRefLightboxIndex}
            filenameFor={r => `referenzbild-${(r.beschreibung || r.id).toString().replace(/[^\w-]+/g, '-').slice(0, 40)}.png`}
          />
        )}

        {stilLightboxIndex !== null && stilvorlagen.some(v => v.vorschau_url) && (() => {
          const items = stilvorlagen.filter(v => v.vorschau_url).map(v => ({
            id: v.id, bild_url: v.vorschau_url, format: 'quadrat', typ: 'foto',
            created_at: v.updated_at || v.created_at, name: v.name,
          }));
          const clamped = Math.max(0, Math.min(stilLightboxIndex, items.length - 1));
          return (
            <Lightbox
              items={items}
              index={clamped}
              onClose={() => setStilLightboxIndex(null)}
              onNavigate={setStilLightboxIndex}
              filenameFor={v => `stil-${(v.name || 'vorlage').replace(/[^\w-]+/g, '-')}.png`}
            />
          );
        })()}
      </section>

      {/* ───────── Rework-Modal ───────── */}
      <Modal
        open={!!reworkTarget}
        onClose={cancelRework}
        title="Creative überarbeiten"
        footer={
          <>
            <button className="btn-ghost" onClick={cancelRework}>
              {reworkBusy ? 'Abbrechen' : 'Schließen'}
            </button>
            <button className="btn-primary" onClick={submitRework} disabled={reworkBusy || !reworkMotiv.trim()}>
              {reworkBusy ? 'Generiere…' : 'Neu generieren'}
            </button>
          </>
        }
      >
        <p className="pane-hint">
          Format bleibt <strong>{reworkTarget?.format === 'story' ? '9:16 (Story)' : reworkTarget?.format === 'feed' ? '4:5 (Feed)' : '1:1 (Feed)'}</strong>. Modus „KI-Bild" — das alte Creative wird ersetzt.
        </p>
        <label className="field field-full">
          <span>Neues Motiv</span>
          <textarea rows={3} value={reworkMotiv} onChange={e => setReworkMotiv(e.target.value)} />
        </label>
      </Modal>

      {/* ───────── Upload-Modal: fertige Creatives hochladen ───────── */}
      <UploadCreativesModal
        open={showCreativeUpload}
        onClose={() => setShowCreativeUpload(false)}
        jobId={job.id}
        onUploaded={(c) => setCreatives(prev => [c, ...prev])}
      />

      {/* ───────── Logo-Positions-Modal ───────── */}
      <LogoPositionModal
        open={!!logoPosTarget}
        creative={logoPosTarget}
        logoUrl={kunde?.logo_url}
        logoTransparentUrl={kunde?.logo_transparent_url}
        onClose={() => setLogoPosTarget(null)}
        onSaved={(updated) => setCreatives(prev => prev.map(c => c.id === updated.id ? updated : c))}
      />

      {/* ───────── Textblock-Positions-Modal ───────── */}
      <TextPositionModal
        open={!!textPosTarget}
        creative={textPosTarget}
        onClose={() => setTextPosTarget(null)}
        onSaved={(updated) => setCreatives(prev => prev.map(c => c.id === updated.id ? updated : c))}
      />

      {/* ───────── Logo-Tausch auf bestehende Creatives ───────── */}
      <LogoRefreshModal
        open={showLogoRefresh}
        jobId={job.id}
        onClose={() => setShowLogoRefresh(false)}
        onDone={() => { loadGalerie(); loadLogoStatus(); }}
      />

      {/* ───────── Gezielt ändern (kleiner Eingriff) ───────── */}
      <CreativeEditModal
        open={!!editTarget}
        creative={editTarget}
        initialWunsch={editInitialWunsch}
        onClose={() => setEditTarget(null)}
        onApplied={(neu, original) => {
          setCreatives(prev => [neu, ...prev]);
          setEditTarget(null);
          // Default: Ja — die neue Version ersetzt in ~90% das Original.
          // Deferred, damit die Abfrage NACH dem Schliessen des Modals kommt.
          setTimeout(async () => {
            const jaArchivieren = window.confirm(
              'Neue Version übernommen.\n\nAltes Creative archivieren? Die neue Version ersetzt es meist.\n\n„OK" = archivieren (bleibt wiederherstellbar)   ·   „Abbrechen" = beide behalten'
            );
            if (jaArchivieren && original?.id) {
              try {
                await api(`/creatives/${original.id}/archivieren`, { method: 'POST' });
                setCreatives(prev => prev.filter(c => c.id !== original.id));
              } catch (err) { alert('Archivieren fehlgeschlagen: ' + err.message); }
            }
          }, 0);
        }}
      />

      <LayoutVorlageModal
        open={showLayoutModal}
        job={job}
        vorlage={layoutVorlage}
        fotoId={fotoId}
        spruch={spruch}
        onClose={() => setShowLayoutModal(false)}
        onCreated={(neue) => {
          if (Array.isArray(neue) && neue.length) setCreatives(prev => [...neue, ...prev]);
          setShowLayoutModal(false);
        }}
      />

      {verbessernFoto && (
        <VerbessernModal
          foto={verbessernFoto}
          onClose={() => setVerbessernFoto(null)}
          onDone={(neu) => {
            setPersonen(prev => [neu, ...prev]);
            setVerbessernFoto(null);
          }}
        />
      )}
      {animierenFoto && (
        <AnimierenModal
          photo={animierenFoto}
          job={job}
          onClose={() => setAnimierenFoto(null)}
          onStarted={() => { loadGalerie(); startAnimatePolling(); }}
        />
      )}
    </div>
  );
}

const VERBESSERN_OPTIONS = [
  { k: 'qualitaet',     t: '📸 Qualität verbessern',            d: 'Beleuchtung, Kontrast, Schärfe, Farben, weniger Rauschen. Personen und Szene bleiben unverändert.' },
  { k: 'hg_aufraeumen', t: '🧹 Hintergrund aufräumen',          d: 'Chaos im Hintergrund beruhigen oder dezent tauschen (Werkstatt-Chaos → aufgeräumte Werkstatt). Person bleibt authentisch.' },
  { k: 'hg_ersetzen',   t: '🌆 Hintergrund komplett ersetzen',  d: 'Person freistellen und in ein neues Setting stellen. Setting frei eingeben — für Fälle mit unbrauchbarem Original.' },
  { k: 'ausschnitt',    t: '📐 Ausschnitt & Perspektive optimieren', d: 'Besserer Ausschnitt, schiefe Aufnahmen begradigen, störende Bildränder entfernen.' },
  { k: 'atmosphaere',   t: '🎬 Atmosphäre & Look verbessern',    d: 'Für gute Fotos mit langweiliger Stimmung — macht aus dem Schnappschuss ein Kampagnen-Bild. Inhalt bleibt unverändert.' },
];

function VerbessernModal({ foto, onClose, onDone }) {
  const [selected, setSelected] = useState(() => new Set(['qualitaet']));
  const [setting, setSetting] = useState('');
  const [atmosphaereSetting, setAtmosphaereSetting] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [previewUrl, setPreviewUrl] = useState(null);
  const [appliedOpts, setAppliedOpts] = useState([]);

  function toggle(k) {
    setSelected(prev => { const n = new Set(prev); n.has(k) ? n.delete(k) : n.add(k); return n; });
  }

  async function generate() {
    if (selected.size === 0) { setErr('Bitte mindestens eine Verbesserungs-Option wählen.'); return; }
    if (selected.has('hg_ersetzen') && !setting.trim()) {
      setErr('Bei „Hintergrund komplett ersetzen" bitte das gewünschte Setting eingeben.');
      return;
    }
    setBusy(true); setErr(''); setPreviewUrl(null);
    try {
      const optionen = Array.from(selected);
      const body = { optionen };
      if (selected.has('hg_ersetzen')) body.hintergrund_setting = setting.trim();
      if (selected.has('atmosphaere') && atmosphaereSetting.trim()) body.atmosphaere_setting = atmosphaereSetting.trim();
      const res = await api(`/kunden/referenzbilder/${foto.id}/verbessern`, { method: 'POST', body });
      setPreviewUrl(res.preview_url);
      setAppliedOpts(res.angewendete_optionen || optionen);
    } catch (e) {
      setErr(e.message);
    } finally { setBusy(false); }
  }

  async function save() {
    setSaving(true); setErr('');
    try {
      const res = await api(`/kunden/referenzbilder/${foto.id}/verbessern/save`, {
        method: 'POST', body: { preview_url: previewUrl, angewendete_optionen: appliedOpts },
      });
      onDone(res.referenzbild);
    } catch (e) { setErr(e.message); setSaving(false); }
  }

  const optListStr = appliedOpts.map(k => VERBESSERN_OPTIONS.find(o => o.k === k)?.t || k).join(' · ');

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, padding: 22, width: previewUrl ? 820 : 620, maxWidth: '100%', maxHeight: '92vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', gap: 14, marginBottom: 14 }}>
          <img src={foto.bild_url} alt="" style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 8, border: '1px solid #ececea', flexShrink: 0 }} />
          <div>
            <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>✨ Foto mit KI verbessern</h2>
            <p style={{ margin: 0, fontSize: 12, color: '#5a5955' }}>
              Mehrere Optionen kombinierbar. Gesichter und Personen bleiben authentisch — keine Beautify.
              Bearbeitung dauert ~30–60 Sekunden.
            </p>
          </div>
        </div>

        {!previewUrl && (
          <>
            <div style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
              {VERBESSERN_OPTIONS.map(o => (
                <label key={o.k} style={{
                  display: 'flex', gap: 10, alignItems: 'flex-start',
                  padding: '10px 12px', border: `1px solid ${selected.has(o.k) ? '#0a0a0a' : '#ececea'}`,
                  borderRadius: 10, cursor: 'pointer', background: selected.has(o.k) ? '#fafaf8' : '#fff',
                }}>
                  <input type="checkbox" checked={selected.has(o.k)} onChange={() => toggle(o.k)} style={{ marginTop: 3 }} />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{o.t}</div>
                    <div style={{ fontSize: 11, color: '#5a5955' }}>{o.d}</div>
                  </div>
                </label>
              ))}
            </div>

            {selected.has('hg_ersetzen') && (
              <div style={{ marginBottom: 12, padding: 10, background: '#fafaf8', borderRadius: 8 }}>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#5a5955', marginBottom: 4 }}>
                  Neues Setting beschreiben
                </label>
                <input value={setting} onChange={e => setSetting(e.target.value)}
                  placeholder='z.B. "moderner Heizungskeller", "Baustelle bei Sonnenlicht", "aufgeräumtes Büro mit Tageslicht"'
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid #ececea', borderRadius: 6, fontSize: 13 }} />
              </div>
            )}

            {selected.has('atmosphaere') && (
              <div style={{ marginBottom: 12, padding: 10, background: '#fafaf8', borderRadius: 8 }}>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#5a5955', marginBottom: 4 }}>
                  Gewünschte Stimmung (optional)
                </label>
                <input value={atmosphaereSetting} onChange={e => setAtmosphaereSetting(e.target.value)}
                  placeholder='z.B. "Sonnenuntergang", "kraftvoll & energiegeladen", "früher Morgen"'
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid #ececea', borderRadius: 6, fontSize: 13 }} />
              </div>
            )}
          </>
        )}

        {previewUrl && (
          <>
            <div style={{ fontSize: 12, color: '#5a5955', marginBottom: 8 }}>
              Angewendet: <strong>{optListStr}</strong>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 14 }}>
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#5a5955', marginBottom: 4 }}>Vorher (Original)</div>
                <img src={foto.bild_url} alt="Original" style={{ width: '100%', borderRadius: 8, border: '1px solid #ececea', display: 'block' }} />
              </div>
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#0a0a0a', marginBottom: 4 }}>Nachher ✨</div>
                <img src={previewUrl} alt="Verbessert" style={{ width: '100%', borderRadius: 8, border: '2px solid #7c3aed', display: 'block' }} />
              </div>
            </div>
          </>
        )}

        {err && <div style={{ color: '#c1272d', fontSize: 12, marginBottom: 10 }}>{err}</div>}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button onClick={onClose} disabled={busy || saving}
            style={{ background: 'transparent', border: '1px solid #ececea', padding: '8px 16px', borderRadius: 8, cursor: 'pointer' }}>
            Abbrechen
          </button>
          {!previewUrl && (
            <button onClick={generate} disabled={busy || selected.size === 0}
              style={{ background: '#0a0a0a', color: '#d4ff00', border: 'none', padding: '8px 20px', borderRadius: 8, cursor: busy ? 'wait' : 'pointer', fontWeight: 600 }}>
              {busy ? '⏳ Erzeuge Vorschau…' : '✨ Vorschau erzeugen'}
            </button>
          )}
          {previewUrl && (
            <>
              <button onClick={generate} disabled={busy || saving}
                style={{ background: 'transparent', border: '1px solid #ececea', padding: '8px 16px', borderRadius: 8, cursor: busy ? 'wait' : 'pointer' }}>
                {busy ? '⏳ Neuer Versuch…' : '🔄 Neu versuchen'}
              </button>
              <button onClick={save} disabled={busy || saving}
                style={{ background: '#0a0a0a', color: '#d4ff00', border: 'none', padding: '8px 20px', borderRadius: 8, cursor: saving ? 'wait' : 'pointer', fontWeight: 600 }}>
                {saving ? '⏳ Speichere…' : '✓ Übernehmen'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

import { versandGesperrt } from '../eigene-anzeige.js';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { supabase } from '../supabase.js';
import {
  streamCreativesZip, streamAdCopiesPdf,
  generateAnschreibensVorschlag, sendEntwurfsMail,
} from '../exports.js';
import { sendReaktivierungsMail, sendKampagneLiveMail, sendKampagnePauseMail, sendEntwurfReminder, sendTerminEinladung } from '../mail.js';
import { TERMINE, getTerminMeta } from '../termine.js';
import { renderEmail, renderProjekttypMail } from '../email-templates.js';
import { logReaktivierung, notifyKunde } from '../close.js';
import { getPublicBaseUrl, getBranding } from '../branding.js';
import { normalizeResendMode, resolveVersandVariante } from '../versand-variante.js';
import { t, stripLeadingGreeting } from '../anrede.js';
import { buildAktivitaet } from '../aktivitaet.js';
import { TYP_TESTMAIL, istInternerVersand } from '../versand-intern.js';

const router = Router();

/* GET /api/jobs/:id/aktivitaet — chronologische Aktivitäts-Timeline (neueste zuerst).
   Gemeinsame Quelle für die Timeline im Export-Tab und die "Zuletzt"-Zeile im Kopf. */
router.get('/jobs/:id/aktivitaet', async (req, res) => {
  try {
    const events = await buildAktivitaet(req.params.id);
    res.json({ events });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Stellt sicher dass der Job einen review_token hat. Gibt ihn zurück.
async function ensureReviewToken(jobId, existing) {
  if (existing) return existing;
  const token = randomUUID();
  await supabase.from('talentone_jobs').update({ review_token: token }).eq('id', jobId);
  return token;
}

async function loadFullJob(jobId) {
  const { data: job, error: jE } = await supabase
    .from('talentone_jobs').select('*').eq('id', jobId).single();
  if (jE || !job) throw new Error('Job nicht gefunden.');
  const { data: kunde } = await supabase
    .from('talentone_kunden').select('*').eq('id', job.kunde_id).single();
  const { data: creatives = [] } = await supabase
    .from('talentone_creatives').select('*').eq('job_id', jobId)
    .neq('archiviert', true)
    .order('created_at', { ascending: false });
  const { data: adcopies = [] } = await supabase
    .from('talentone_adcopies').select('*').eq('job_id', jobId);
  const { data: funnel } = await supabase
    .from('talentone_funnels').select('*').eq('job_id', jobId).eq('sprache', 'de').order('created_at', { ascending: false }).limit(1).maybeSingle();
  return { job, kunde, creatives, adcopies, funnel };
}

function filterByIds(list, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return list;
  const set = new Set(ids);
  return list.filter(x => set.has(x.id));
}

// Strikte Variante für kundengerichteten Versand: es geht AUSSCHLIESSLICH raus, was
// explizit angehakt wurde. Kein Fallback auf „alle" — eine leere/fehlende Auswahl
// ergibt eine leere Liste (der Button ist im Frontend dann deaktiviert).
function filterByIdsStrict(list, ids) {
  if (!Array.isArray(ids)) return [];
  const set = new Set(ids);
  return list.filter(x => set.has(x.id));
}

/* GET /api/jobs/:id/export — Übersichts-Daten für den Export-Tab */
router.get('/jobs/:id/export', async (req, res) => {
  try {
    const data = await loadFullJob(req.params.id);
    const baseUrl = getPublicBaseUrl(data.kunde?.agentur);
    const funnelUrl = !data.funnel?.id ? null
      : (data.funnel.extern && data.funnel.extern_url) ? data.funnel.extern_url
      : `${baseUrl}/f/${data.funnel.id}`;
    res.json({ ...data, funnel_url: funnelUrl });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/export/zip  body: { creative_ids?: [] } — streamt ZIP */
router.post('/jobs/:id/export/zip', async (req, res) => {
  try {
    const { job, kunde, creatives } = await loadFullJob(req.params.id);
    const selected = filterByIds(creatives, req.body?.creative_ids).filter(c => !versandGesperrt(c));
    if (selected.length === 0) return res.status(400).json({ error: 'Keine versendbaren Creatives ausgewählt (ohne Foto-Freigabe gesperrt).' });
    await streamCreativesZip(res, { job, kunde, creatives: selected });
  } catch (err) {
    console.error('[export/zip]', err.message);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/export/pdf  body: { adcopy_ids?: [] } — streamt PDF */
router.post('/jobs/:id/export/pdf', async (req, res) => {
  try {
    const { job, kunde, adcopies } = await loadFullJob(req.params.id);
    const selected = filterByIds(adcopies, req.body?.adcopy_ids);
    if (selected.length === 0) return res.status(400).json({ error: 'Keine Ad-Copies ausgewählt.' });
    await streamAdCopiesPdf(res, { job, kunde, adcopies: selected });
  } catch (err) {
    console.error('[export/pdf]', err.message);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/export/anschreiben — Claude-Vorschlag (runden-bewusst) */
router.post('/jobs/:id/export/anschreiben', async (req, res) => {
  try {
    const { job, kunde } = await loadFullJob(req.params.id);
    // Folgerunde-Erkennung: primär das Client-Signal (mode='new_round'); fehlt es,
    // aus dem echten Zustand ableiten (schon mal ein Entwurf raus UND Kundenreaktion —
    // gleiche Heuristik wie beim Versand). Nur dann heißt es "überarbeitet nach Feedback".
    let neueRunde = req.body?.neueRunde === true;
    let runde = Number(req.body?.runde) || null;
    if (req.body?.neueRunde === undefined) {
      const { data: latestReview } = await supabase.from('talentone_reviews')
        .select('runde, status, manuell_beantwortet').eq('job_id', req.params.id)
        .order('runde', { ascending: false }).limit(1).maybeSingle();
      const { data: frueherVersand } = await supabase.from('talentone_versand')
        .select('id').eq('job_id', req.params.id).like('typ', 'entwurf%').limit(1).maybeSingle();
      const hatKundenReaktion = !!(latestReview && (
        ['aenderungen', 'freigegeben'].includes(latestReview.status) || latestReview.manuell_beantwortet));
      if (frueherVersand && hatKundenReaktion) {
        neueRunde = true;
        runde = runde || ((Number(latestReview?.runde) || 1) + 1);
      }
    }
    const text = await generateAnschreibensVorschlag(job, kunde, { neueRunde, runde: runde || 2 });
    res.json({ text });
  } catch (err) {
    console.error('[export/anschreiben]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/export/email
   body: { to, betreff, anschreiben, creative_ids, adcopy_ids, include_funnel }
   Automatik: wenn zur Zeit des Versands bereits eine Review mit
   status='aenderungen' existiert, wird dieser Versand als „Runde N+1"
   markiert — eine neue leere Review-Row angelegt, Betreff/Body-Präfix,
   Versand-Historie mit typ='entwurf_runde_N', und das verknüpfte Projekt
   springt von „feedbackschleife" zurück auf „warte_auf_go" + Auto-
   Kommentar. */
router.post('/jobs/:id/export/email', async (req, res) => {
  // resend_mode:
  //   'new_round'  → frische Feedback-Runde starten (Kunden-Reaktion + Überarbeitung)
  //   'same_round' → gleiche Runde erneut versenden (Mail untergegangen, versehentlich freigegeben,
  //                  Reminder mit Inhalt). Setzt die aktuelle Runde wieder auf 'offen'.
  //   undefined    → Auto-Guess: neue Runde nur wenn Vorrunde 'aenderungen'/'freigegeben' war.
  //                  Fuer Rueckwaertskompatibilitaet mit aelteren Frontend-Versionen.
  const { to, betreff, anschreiben, creative_ids, adcopy_ids, include_funnel, resend_mode } = req.body || {};
  if (!to?.trim()) return res.status(400).json({ error: 'Empfänger-Mail fehlt.' });
  // resend_mode ist nur ein optionaler UI-Hinweis (Erstversand schickt z.B.
  // 'first'). Kein harter Fehler mehr — die Variante wird unten aus dem echten
  // DB-Zustand abgeleitet. normalizeResendMode() behaelt nur 'new_round'/'same_round'.
  const resendHint = normalizeResendMode(resend_mode);

  try {
    const { job, kunde, creatives, adcopies, funnel } = await loadFullJob(req.params.id);
    // Nur interne Empfänger oder Testkunde → Testmail: keine Review-Runde, kein Status.
    if (istInternerVersand(to, kunde)) {
      await sendeTestmail(req, to.trim(), { ...req.body, mailKontext: 'entwurf' });
      return res.json({ ok: true, testmail: true });
    }
    const baseUrl = getPublicBaseUrl(kunde?.agentur);
    const selCreatives = filterByIdsStrict(creatives, creative_ids).filter(c => !versandGesperrt(c));
    const selAdcopies = filterByIdsStrict(adcopies, adcopy_ids);
    const funnelUrl = !include_funnel || !funnel?.id ? null
      : (funnel.extern && funnel.extern_url) ? funnel.extern_url
      : `${baseUrl}/f/${funnel.id}`;
    const sheetUrl = include_funnel && funnel?.extern_sheet_url ? funnel.extern_sheet_url : null;

    // Review-Token sicherstellen + URL bauen
    const reviewToken = await ensureReviewToken(job.id, job.review_token);
    const reviewUrl = `${baseUrl}/review/${reviewToken}`;

    const { data: latestReview } = await supabase.from('talentone_reviews')
      .select('id, runde, status, manuell_beantwortet')
      .eq('job_id', job.id)
      .order('runde', { ascending: false }).limit(1).maybeSingle();

    // ── Variante aus dem ECHTEN Zustand ableiten, nicht aus der Rundennummer ──
    // Die Rundennummer allein sagt nichts: Runde 1 ist ein Erstversand, keine
    // Ueberarbeitung. Massgeblich ist: (a) ging ueberhaupt schon mal ein Entwurf
    // raus? (b) hat der Kunde darauf reagiert?
    const { data: frueherVersand } = await supabase.from('talentone_versand')
      .select('id').eq('job_id', job.id).like('typ', 'entwurf%').limit(1).maybeSingle();
    const hatteVersand = !!frueherVersand;
    const hatKundenReaktion = !!(latestReview && (
      ['aenderungen', 'freigegeben'].includes(latestReview.status) || latestReview.manuell_beantwortet
    ));

    // 'erstversand' | 'resend' | 'neue_runde' — Erstversand gewinnt IMMER, wenn
    // noch nie etwas raus ist; neue Runde nur mit echter Kundenreaktion.
    const variante = resolveVersandVariante({ resendHint, hatteVersand, hatKundenReaktion });

    const istNeueRunde = variante === 'neue_runde';
    const neueRundeNr = istNeueRunde
      ? ((Number(latestReview?.runde) || 0) + 1)
      : (Number(latestReview?.runde) || 1);

    if (variante === 'erstversand' && !latestReview) {
      // Erstversand: offene Review-Row fuer Runde 1 anlegen
      await supabase.from('talentone_reviews').insert({
        job_id: job.id, token: reviewToken,
        status: 'offen', kommentare: null, kommentare_snapshot: null,
        runde: 1,
      });
    } else if (istNeueRunde) {
      // Frische offene Review-Row fuer die neue Runde
      await supabase.from('talentone_reviews').insert({
        job_id: job.id, token: reviewToken,
        status: 'offen', kommentare: null, kommentare_snapshot: null,
        runde: neueRundeNr,
      });
    } else if (latestReview?.id && latestReview.status !== null) {
      // Gleiche Runde: bestehende Row wieder auf 'offen' setzen (Kunde kann
      // erneut kommentieren, auch wenn er vorher freigegeben oder Aenderungen
      // gesendet hatte).
      await supabase.from('talentone_reviews')
        .update({ status: 'offen', kommentare: null, kommentare_snapshot: null,
                  manuell_beantwortet: false, manuell_notiz: null,
                  reminder_intern_gesendet_at: null,
                  updated_at: new Date().toISOString() })
        .eq('id', latestReview.id);
    }

    // Gesendete Auswahl an der aktuellen Runde festhalten: die Review-Seite zeigt
    // ausschliesslich genau diese Creatives/Ad-Copies (nicht alle der Stelle).
    await supabase.from('talentone_reviews')
      .update({ auswahl: { creative_ids: selCreatives.map(c => c.id), adcopy_ids: selAdcopies.map(a => a.id) } })
      .eq('job_id', job.id).eq('kontext', 'entwurf').eq('runde', neueRundeNr);

    // ── Drei klar getrennte Varianten ──
    const rundePrefix = istNeueRunde ? `[Runde ${neueRundeNr}] ` : '';
    // Betreff + Intro-Prefix aus editierbaren Vorlagen (entwurf_runde / _neue_runde /
    // _resend). Fehlt eine Vorlage, greift der bisherige Code-Default 1:1.
    const roundKey = istNeueRunde ? 'entwurf_neue_runde' : (variante === 'resend' ? 'entwurf_resend' : 'entwurf_runde');
    const tplRound = await renderEmail(roundKey, kunde, { runde: neueRundeNr, stelle: job?.stelle || '' });
    // Betreff folgt der Anrede des Kunden (Du/Sie).
    const standardBetreff = tplRound?.subject || (istNeueRunde
      ? t(kunde, `Deine überarbeiteten Entwürfe — Runde ${neueRundeNr}`, `Ihre überarbeiteten Entwürfe — Runde ${neueRundeNr}`)
      : t(kunde, 'Deine Entwürfe sind fertig 🎨', 'Ihre Entwürfe sind fertig 🎨'));

    // Sicherheitsnetz: Ein Client (z. B. alter Cache) darf keinen
    // "ueberarbeitet/Runde X"-Betreff auf einen Erstversand/Resend setzen.
    const clientBetreff = (betreff || '').trim();
    const betreffKlingtNachUeberarbeitung = /überarbeitet|ueberarbeitet|Runde\s*\d/i.test(clientBetreff);
    const finalBetreff = istNeueRunde
      ? standardBetreff
      : (clientBetreff && !betreffKlingtNachUeberarbeitung ? clientBetreff : standardBetreff);

    // Intro-Prefix ist variantengesteuert — nur die echte Feedback-Runde
    // bedankt sich fuers Feedback.
    const introPrefix = variante === 'neue_runde'
      ? (tplRound?.body || t(kunde, 'Danke für dein Feedback! Wir haben die Entwürfe überarbeitet — schau sie dir an:', 'Danke für Ihr Feedback! Wir haben die Entwürfe überarbeitet — sehen Sie sie sich an:'))
      : variante === 'resend'
        ? (tplRound?.body || t(kunde, 'Hier nochmal deine Entwürfe:', 'Hier nochmal Ihre Entwürfe:'))
        : null; // Erstversand: kein Bezug auf Feedback/Vorrunde
    // Anschreiben ohne eigene Begrüßung — die Grußzeile setzt der Renderer zentral.
    const anschreibenClean = stripLeadingGreeting(anschreiben || '');
    const finalAnschreiben = introPrefix
      ? `${introPrefix}\n\n${anschreibenClean}`.trim()
      : (anschreibenClean || null);

    // AVV-Fallback: falls der Kunde noch nicht akzeptiert hat, dezenten
    // Bestätigungs-Link in die Entwürfe-Mail geben (Public-Token-Seite).
    let avvUrl = null;
    try {
      const { getAnnahme } = await import('../avv.js');
      if (!(await getAnnahme(kunde.id))) {
        const { data: k } = await supabase.from('talentone_kunden')
          .select('portal_token').eq('id', kunde.id).maybeSingle();
        if (k?.portal_token) avvUrl = `${baseUrl}/avv/${k.portal_token}`;
      }
    } catch (e) { console.warn('[entwurf avv]', e.message); }

    // ── Hard-Stop: anonyme Stelle, aber echte Kundenidentität in kandidatensichtbaren
    //    Inhalten (Ad-Copies/Creatives)? Versand stoppen bis bestätigt. ──
    const { anonymAktiv, identitaetsTokens, findeLeaks } = await import('../identitaet.js');
    if (anonymAktiv(job) && !req.body?.leak_bestaetigt) {
      const tokens = identitaetsTokens(kunde); // kunde = echter Kunde aus loadFullJob
      const texte = [];
      for (const a of (selAdcopies || [])) {
        if (a?.text) texte.push(a.text);
        for (const u of (a?.ueberschriften || [])) texte.push(u);
      }
      for (const c of (selCreatives || [])) { if (c?.prompt) texte.push(c.prompt); }
      const treffer = findeLeaks(texte, tokens);
      if (treffer.length) {
        return res.status(409).json({
          error: 'identitaets_leak',
          treffer,
          hinweis: `Anonyme Stelle „${job.anonym?.name || ''}": In den Entwürfen taucht die echte Identität auf (${treffer.join(', ')}). Versand gestoppt — bitte Texte prüfen oder bewusst bestätigen.`,
        });
      }
    }

    await sendEntwurfsMail({
      to: to.trim(),
      betreff: finalBetreff, anschreiben: finalAnschreiben,
      job, kunde,
      creatives: selCreatives, adcopies: selAdcopies,
      funnelUrl, sheetUrl, reviewUrl, avvUrl,
    });

    // Historie speichern (mit Runden-Marker)
    // Bei "same_round" markieren wir den Versand als 'entwurf_resend' — damit
    // die Timeline "↩️ Runde X erneut gesendet" sauber unterscheidet.
    const historyTyp = variante === 'resend'
      ? `entwurf_resend_${neueRundeNr}`
      : `entwurf_runde_${neueRundeNr}`;
    const historyBetreff = variante === 'neue_runde'
      ? `${rundePrefix}${finalBetreff || ''}`.trim() || null
      : variante === 'resend'
        ? `↩️ Runde ${neueRundeNr} erneut gesendet — ${finalBetreff || ''}`.trim()
        : (finalBetreff || null);
    const { error: insErr } = await supabase.from('talentone_versand').insert({
      job_id: job.id,
      empfaenger: to.trim(),
      betreff: historyBetreff,
      gesendet_von: req.user?.email || null,
      typ: historyTyp,
      inhalte: {
        creative_ids: selCreatives.map(c => c.id),
        adcopy_ids: selAdcopies.map(a => a.id),
        funnel_url: funnelUrl,
        anschreiben: finalAnschreiben,
        runde: neueRundeNr,
        variante,
        resend_mode: resend_mode || null,
      },
    });
    if (insErr) console.warn('[export/email] Historie-Insert:', insErr.message);

    // Close-Note (best-effort)
    const dateNow = new Date().toLocaleDateString('de-DE');
    const closeText = variante === 'resend'
      ? `↩️ Runde ${neueRundeNr} erneut gesendet an ${to.trim()} · ${dateNow}`
      : variante === 'neue_runde'
        ? `📤 Überarbeitete Entwürfe (Runde ${neueRundeNr}) an Kunden gesendet — ${selCreatives.length} Creative(s), ${selAdcopies.length} Ad Copy(s) · ${dateNow}`
        : `📤 Entwürfe an Kunden gesendet (Erstversand) — ${selCreatives.length} Creative(s), ${selAdcopies.length} Ad Copy(s) · ${dateNow}`;
    notifyKunde(kunde, closeText)
      .catch(err => console.warn('[export/email close-note]', err.message));

    // Bei neuer Runde: Projekt-Status auf 'warte_auf_go' + Auto-Kommentar
    if (istNeueRunde && kunde?.id) {
      try {
        const { data: projekt } = await supabase.from('talentone_projekte')
          .select('id, status').eq('kunde_id', kunde.id)
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (projekt) {
          await supabase.from('talentone_projekte').update({
            status: 'warte_auf_go',
            updated_at: new Date().toISOString(),
          }).eq('id', projekt.id);
          const dateDe = new Date().toLocaleDateString('de-DE');
          await supabase.from('talentone_kommentare').insert({
            projekt_id: projekt.id,
            autor: req.user?.email || 'System',
            text: `📤 Überarbeitete Entwürfe (Runde ${neueRundeNr}) an Kunden gesendet am ${dateDe}`,
            quelle: 'system',
          });
        }
      } catch (err) { console.warn('[export/email] Runde-N-Projekt-Sync:', err.message); }
    }

    res.json({ ok: true, runde: neueRundeNr, ist_neue_runde: istNeueRunde });
  } catch (err) {
    console.error('[export/email]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* Gemeinsame, MUTATIONSFREIE Aufbereitung der Entwurfs-Mail-Eingaben für Vorschau +
   Testmail: kein Review-Token wird erzeugt, keine Review-Row, kein Versand, keine
   Status-Änderung. Rendert später über EXAKT dieselbe sendEntwurfsMail wie der echte
   Versand (keine zweite Render-Logik). */
async function bereiteEntwurfInputs(jobId, body) {
  const { betreff, anschreiben, creative_ids, adcopy_ids, include_funnel, mailKontext } = body || {};
  const { job, kunde, creatives, adcopies, funnel } = await loadFullJob(jobId);
  const baseUrl = getPublicBaseUrl(kunde?.agentur);
  const funnelUrl = !include_funnel || !funnel?.id ? null
    : (funnel.extern && funnel.extern_url) ? funnel.extern_url
    : `${baseUrl}/f/${funnel.id}`;
  const sheetUrl = include_funnel && funnel?.extern_sheet_url ? funnel.extern_sheet_url : null;
  // Bestehenden Review-Token nutzen (read-only Ansicht, keine Rotation), sonst — wenn noch
  // NIE echt versandt wurde — auf eine token-freie Hinweis-Seite verlinken statt ins Leere.
  // NIE einen Token erzeugen (keine Mutation, keine Kunden-Sichtbarkeit).
  const reviewUrl = job.review_token ? `${baseUrl}/review/${job.review_token}` : `${baseUrl}/review-test`;
  const istUpdate = mailKontext === 'update';
  const tplRound = await renderEmail(istUpdate ? 'kampagne_update' : 'entwurf_runde', kunde, { stelle: job?.stelle || '' });
  const finalBetreff = (betreff || '').trim() || tplRound?.subject
    || (istUpdate
      ? t(kunde, 'Neue Werbeanzeigen für deine Kampagne 📬', 'Neue Werbeanzeigen für Ihre Kampagne 📬')
      : t(kunde, 'Deine Entwürfe sind fertig 🎨', 'Ihre Entwürfe sind fertig 🎨'));
  let avvUrl = null;
  try {
    const { getAnnahme } = await import('../avv.js');
    if (!(await getAnnahme(kunde.id))) {
      const { data: k } = await supabase.from('talentone_kunden').select('portal_token').eq('id', kunde.id).maybeSingle();
      if (k?.portal_token) avvUrl = `${baseUrl}/avv/${k.portal_token}`;
    }
  } catch (e) { console.warn('[entwurf-vorschau avv]', e.message); }
  return {
    job, kunde,
    selCreatives: filterByIdsStrict(creatives, creative_ids).filter(c => !versandGesperrt(c)),
    selAdcopies: filterByIdsStrict(adcopies, adcopy_ids),
    funnelUrl, sheetUrl, reviewUrl, avvUrl,
    finalBetreff, anschreiben: anschreiben || null,
    variant: istUpdate ? 'update' : 'entwurf',
  };
}

/* POST /api/jobs/:id/export/email/vorschau — rendert die Entwurfs-Mail (exakt der Stand,
   der verschickt würde) OHNE Versand/Mutation. Antwort: { html, subject, from }. */
router.post('/jobs/:id/export/email/vorschau', async (req, res) => {
  try {
    const p = await bereiteEntwurfInputs(req.params.id, req.body);
    const out = await sendEntwurfsMail({
      to: 'vorschau@example.com', betreff: p.finalBetreff, anschreiben: p.anschreiben,
      job: p.job, kunde: p.kunde, creatives: p.selCreatives, adcopies: p.selAdcopies,
      funnelUrl: p.funnelUrl, sheetUrl: p.sheetUrl, reviewUrl: p.reviewUrl, avvUrl: p.avvUrl,
      variant: p.variant, renderOnly: true,
    });
    res.json({ html: out.html, subject: out.subject, from: out.from });
  } catch (err) { console.error('[export/email/vorschau]', err.message); res.status(500).json({ error: err.message }); }
});

/* Verschickt die fertige Mail als Test ([TEST]-Betreff, kein interner BCC). Ändert weder
   Review noch Projekt-Status und schreibt keine Close-Notiz. Interner Versand steht als
   „Testmail intern" im Verlauf. */
async function sendeTestmail(req, to, body) {
  const p = await bereiteEntwurfInputs(req.params.id, body);
  const betreff = `[TEST] ${p.finalBetreff}`;
  await sendEntwurfsMail({
    to, betreff, anschreiben: p.anschreiben,
    job: p.job, kunde: p.kunde, creatives: p.selCreatives, adcopies: p.selAdcopies,
    funnelUrl: p.funnelUrl, sheetUrl: p.sheetUrl, reviewUrl: p.reviewUrl, avvUrl: p.avvUrl,
    variant: p.variant, internBcc: false,
  });
  if (!istInternerVersand(to, p.kunde)) return;
  const { error } = await supabase.from('talentone_versand').insert({
    job_id: p.job.id, empfaenger: to, betreff,
    gesendet_von: req.user?.email || null, typ: TYP_TESTMAIL,
    inhalte: {
      creative_ids: p.selCreatives.map(c => c.id), adcopy_ids: p.selAdcopies.map(a => a.id),
      kontext: p.variant,
    },
  });
  if (error) console.warn('[testmail] Historie-Insert:', error.message);
}

/* POST /api/jobs/:id/export/email/testmail — Testmail an eine frei wählbare Adresse
   (Vorgabe: eingeloggter Nutzer). */
router.post('/jobs/:id/export/email/testmail', async (req, res) => {
  // Empfänger frei wählbar (Frontend füllt mit der Adresse des eingeloggten Nutzers vor);
  // Fallback auf req.user.email.
  const to = (req.body?.to || req.user?.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(400).json({ error: 'Bitte eine gültige Empfänger-Adresse angeben.' });
  try {
    await sendeTestmail(req, to, req.body);
    res.json({ ok: true, to });
  } catch (err) { console.error('[export/email/testmail]', err.message); res.status(503).json({ error: err.message }); }
});

/* POST /api/jobs/:id/export/kampagne-update
   Kampagnen-Update während der Live-Phase: neue/optimierte Creatives, die der Kunde
   freigeben muss, bevor sie live gehen. Eigener Review-Strom (kontext='update') mit
   getrennter Runden-Zählung ("Update N"). Der Projekt-Status bleibt 'live' — es wird
   nur der Sub-Status update_feedback_status='offen' gesetzt.
   body: { to, betreff, anschreiben, creative_ids, adcopy_ids, include_funnel, resend_mode } */
router.post('/jobs/:id/export/kampagne-update', async (req, res) => {
  const { to, betreff, anschreiben, creative_ids, adcopy_ids, include_funnel, resend_mode } = req.body || {};
  if (!to?.trim()) return res.status(400).json({ error: 'Empfänger-Mail fehlt.' });
  const resendHint = normalizeResendMode(resend_mode);

  try {
    const { job, kunde, creatives, adcopies, funnel } = await loadFullJob(req.params.id);
    if (istInternerVersand(to, kunde)) {
      await sendeTestmail(req, to.trim(), { ...req.body, mailKontext: 'update' });
      return res.json({ ok: true, testmail: true });
    }
    const baseUrl = getPublicBaseUrl(kunde?.agentur);
    const selCreatives = filterByIdsStrict(creatives, creative_ids).filter(c => !versandGesperrt(c));
    const selAdcopies = filterByIdsStrict(adcopies, adcopy_ids);
    const funnelUrl = !include_funnel || !funnel?.id ? null
      : (funnel.extern && funnel.extern_url) ? funnel.extern_url
      : `${baseUrl}/f/${funnel.id}`;
    const sheetUrl = include_funnel && funnel?.extern_sheet_url ? funnel.extern_sheet_url : null;

    const reviewToken = await ensureReviewToken(job.id, job.review_token);
    const reviewUrl = `${baseUrl}/review/${reviewToken}?kontext=update`;

    // Nur Update-Runden betrachten (getrennte Zählung von den Entwurfs-Runden)
    const { data: latestReview } = await supabase.from('talentone_reviews')
      .select('id, runde, status, manuell_beantwortet')
      .eq('job_id', job.id).eq('kontext', 'update')
      .order('runde', { ascending: false }).limit(1).maybeSingle();
    const { data: frueherVersand } = await supabase.from('talentone_versand')
      .select('id').eq('job_id', job.id).like('typ', 'update_runde_%').limit(1).maybeSingle();
    const hatteVersand = !!frueherVersand;
    const hatKundenReaktion = !!(latestReview && (
      ['aenderungen', 'freigegeben'].includes(latestReview.status) || latestReview.manuell_beantwortet
    ));
    const variante = resolveVersandVariante({ resendHint, hatteVersand, hatKundenReaktion });
    const istNeueRunde = variante === 'neue_runde';
    const neueRundeNr = istNeueRunde
      ? ((Number(latestReview?.runde) || 0) + 1)
      : (Number(latestReview?.runde) || 1);

    if (variante === 'erstversand' && !latestReview) {
      await supabase.from('talentone_reviews').insert({
        job_id: job.id, token: reviewToken, kontext: 'update',
        status: 'offen', kommentare: null, kommentare_snapshot: null, runde: 1,
      });
    } else if (istNeueRunde) {
      await supabase.from('talentone_reviews').insert({
        job_id: job.id, token: reviewToken, kontext: 'update',
        status: 'offen', kommentare: null, kommentare_snapshot: null, runde: neueRundeNr,
      });
    } else if (latestReview?.id) {
      await supabase.from('talentone_reviews')
        .update({ status: 'offen', kommentare: null, kommentare_snapshot: null,
                  manuell_beantwortet: false, manuell_notiz: null,
                  reminder_intern_gesendet_at: null,
                  updated_at: new Date().toISOString() })
        .eq('id', latestReview.id);
    }

    // Gesendete Auswahl an der aktuellen Update-Runde festhalten (Review-Seite
    // zeigt ausschliesslich diese).
    await supabase.from('talentone_reviews')
      .update({ auswahl: { creative_ids: selCreatives.map(c => c.id), adcopy_ids: selAdcopies.map(a => a.id) } })
      .eq('job_id', job.id).eq('kontext', 'update').eq('runde', neueRundeNr);

    // Projekttyp-Weiche: Neukunden → kampagne_update_neukunden (Text bereits neutral,
    // „Werbeanzeigen/Kampagne"). Fehlt die Neukunden-Variante komplett → abbrechen,
    // statt die Recruiting-Vorlage zu senden.
    const istNeukundenUpd = job?.projekttyp === 'neukundengewinnung';
    const updNeukundenBody = t(kunde,
      'wir haben neue Werbeanzeigen für deine Kampagne erstellt, um die Performance weiter zu verbessern. Schau sie dir an und gib sie frei, damit wir sie live schalten können:',
      'wir haben neue Werbeanzeigen für Ihre Kampagne erstellt, um die Performance weiter zu verbessern. Sehen Sie sie sich an und geben Sie sie frei, damit wir sie live schalten können:');
    const { tpl: tplUpd, block: blockUpd } = await renderProjekttypMail('kampagne_update', kunde,
      { runde: neueRundeNr, stelle: job?.stelle || '' }, { istNeukunden: istNeukundenUpd, neukundenDefaultBody: updNeukundenBody });
    if (blockUpd) return res.status(409).json({ error: 'Neukunden-Vorlage fehlt: kampagne_update_neukunden — Versand abgebrochen.' });
    const standardBetreff = tplUpd?.subject || t(kunde,
      `Neue Werbeanzeigen für deine Kampagne — Update ${neueRundeNr} 📬`,
      `Neue Werbeanzeigen für Ihre Kampagne — Update ${neueRundeNr} 📬`);
    const finalBetreff = (betreff || '').trim() || standardBetreff;
    const introPrefix = tplUpd?.body || updNeukundenBody;
    const finalAnschreiben = `${introPrefix}\n\n${anschreiben || ''}`.trim();

    await sendEntwurfsMail({
      to: to.trim(),
      betreff: finalBetreff, anschreiben: finalAnschreiben,
      job, kunde,
      creatives: selCreatives, adcopies: selAdcopies,
      funnelUrl, sheetUrl, reviewUrl, avvUrl: null,
      variant: 'update',
    });

    const historyTyp = variante === 'resend' ? `update_resend_${neueRundeNr}` : `update_runde_${neueRundeNr}`;
    await supabase.from('talentone_versand').insert({
      job_id: job.id,
      empfaenger: to.trim(),
      betreff: variante === 'resend' ? `↩️ Update ${neueRundeNr} erneut gesendet — ${finalBetreff}` : finalBetreff,
      gesendet_von: req.user?.email || null,
      typ: historyTyp,
      inhalte: {
        creative_ids: selCreatives.map(c => c.id),
        adcopy_ids: selAdcopies.map(a => a.id),
        funnel_url: funnelUrl,
        anschreiben: finalAnschreiben,
        runde: neueRundeNr,
        kontext: 'update',
        variante,
        resend_mode: resend_mode || null,
      },
    });

    notifyKunde(kunde, `📬 Kampagnen-Update (Update ${neueRundeNr}) an Kunden gesendet — ${selCreatives.length} Creative(s) · ${new Date().toLocaleDateString('de-DE')}`)
      .catch(err => console.warn('[export/kampagne-update close-note]', err.message));

    // Projekt bleibt live — nur Sub-Status "Update-Feedback offen" setzen.
    if (kunde?.id) {
      try {
        const { data: projekt } = await supabase.from('talentone_projekte')
          .select('id, status').eq('kunde_id', kunde.id)
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (projekt) {
          await supabase.from('talentone_projekte').update({
            update_feedback_status: 'offen',
            update_feedback_seit: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }).eq('id', projekt.id);
          await supabase.from('talentone_kommentare').insert({
            projekt_id: projekt.id,
            autor: req.user?.email || 'System',
            text: `📬 Kampagnen-Update (Update ${neueRundeNr}) an Kunden gesendet am ${new Date().toLocaleDateString('de-DE')} — wartet auf Freigabe`,
            quelle: 'system',
          });
        }
      } catch (err) { console.warn('[export/kampagne-update] Projekt-Sync:', err.message); }
    }

    res.json({ ok: true, runde: neueRundeNr, ist_neue_runde: istNeueRunde });
  } catch (err) {
    console.error('[export/kampagne-update]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/export/reaktivierung
   body: { to, customText, creative_ids?, create_close_task?, ansprechpartner? } */
router.post('/jobs/:id/export/reaktivierung', async (req, res) => {
  const { to, customText, creative_ids, create_close_task = true, ansprechpartner } = req.body || {};
  if (!to?.trim()) return res.status(400).json({ error: 'Empfänger-Mail fehlt.' });

  try {
    const { job, kunde, creatives } = await loadFullJob(req.params.id);
    const brand = getBranding(kunde?.agentur);
    const selCreatives = filterByIds(creatives, creative_ids);
    const calLink = brand.calReaktivierungUrl || brand.calBeratungsUrl;

    await sendReaktivierungsMail({
      to: to.trim(),
      kunde,
      job,
      ansprechpartner: ansprechpartner || kunde?.ansprechpartner,
      customText,
      creatives: selCreatives,
      calLink,
    });

    // Close-Task (best-effort, blockt niemals)
    let closeResult = null;
    if (create_close_task) {
      closeResult = await logReaktivierung({
        leadIdOrEmail: kunde?.close_lead_id || kunde?.email || to.trim(),
        kundenname: kunde?.firmenname,
        stelle: job?.stelle,
      });
    }

    // Historie speichern
    const { error: insErr } = await supabase.from('talentone_versand').insert({
      job_id: job.id,
      empfaenger: to.trim(),
      betreff: `Reaktivierung: Frische KI-Creatives für ${job.stelle || 'Stelle'}`,
      gesendet_von: req.user?.email || null,
      typ: 'reaktivierung',
      inhalte: {
        creative_ids: selCreatives.map(c => c.id),
        customText: customText || null,
        cal_link: calLink,
        close: closeResult,
      },
    });
    if (insErr) console.warn('[export/reaktivierung] Historie-Insert:', insErr.message);

    res.json({ ok: true, close: closeResult });
  } catch (err) {
    console.error('[export/reaktivierung]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* GET /api/jobs/:id/export/versand — Historie */
router.get('/jobs/:id/export/versand', async (req, res) => {
  const { data, error } = await supabase
    .from('talentone_versand')
    .select('*').eq('job_id', req.params.id)
    .order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json({ versand: data });
});

/* GET /api/jobs/:id/export/review — neueste Review-Antwort + alle Runden.
   `review` ist die aktuelle (höchste runde) — das Frontend nutzt sie für den
   Status-Chip. `runden` ist die absteigend sortierte Liste aller
   abgeschlossenen Runden — Grundlage für die Timeline im Export-Tab. */
router.get('/jobs/:id/export/review', async (req, res) => {
  // Nur Entwurfs-Runden — der Review-Status-Block im Export-Tab bezieht sich auf die
  // Entwurfsphase. Kampagnen-Update-Feedback wird über Badge/Timeline/Nächster-Schritt
  // sichtbar gemacht, nicht hier.
  const { data, error } = await supabase
    .from('talentone_reviews')
    .select('*').eq('job_id', req.params.id).eq('kontext', 'entwurf')
    .order('runde', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  const runden = data || [];
  res.json({ review: runden[0] || null, runden });
});

/* POST /api/jobs/:id/export/kampagne-live
   body: { to?, customText?, set_status_live? }
   Mail an Kunden "🚀 Kampagne ist live!" + setzt das verknüpfte Projekt
   automatisch auf Status 'live' (außer set_status_live = false).
   Speichert in talentone_versand mit typ='kampagne_live', damit das
   Frontend einen "Bereits gemeldet"-Hinweis zeigen kann. */
router.post('/jobs/:id/export/kampagne-live', async (req, res) => {
  const { to, customText, set_status_live = true } = req.body || {};
  try {
    const { job, kunde } = await loadFullJob(req.params.id);
    const recipient = (to || kunde?.email || '').trim();
    if (!recipient) return res.status(400).json({ error: 'Kunden-E-Mail fehlt.' });

    const baseUrl = getPublicBaseUrl(kunde?.agentur);
    // Neukundengewinnung → neutrale Anfragen-Liste (/anfragen/:token); Recruiting →
    // Bewerberliste (/bewerbungen/:token). Token bei Neukunden ggf. anlegen, damit
    // der Portal-Button in der Live-Mail funktioniert.
    const istNeukunden = job?.projekttyp === 'neukundengewinnung';
    let bewerbungenUrl = null;
    if (istNeukunden) {
      let anfragenToken = job.anfragen_token;
      if (!anfragenToken) {
        const { randomUUID } = await import('node:crypto');
        anfragenToken = randomUUID();
        const { error: tokErr } = await supabase.from('talentone_jobs')
          .update({ anfragen_token: anfragenToken }).eq('id', job.id);
        if (tokErr) { console.warn('[kampagne-live] anfragen_token-Anlage:', tokErr.message); anfragenToken = null; }
      }
      bewerbungenUrl = anfragenToken ? `${baseUrl}/anfragen/${anfragenToken}` : null;
    } else {
      bewerbungenUrl = job.bewerbungen_token ? `${baseUrl}/bewerbungen/${job.bewerbungen_token}` : null;
    }

    await sendKampagneLiveMail({
      to: recipient,
      kunde,
      job,
      ansprechpartner: kunde?.ansprechpartner,
      customText,
      bewerbungenUrl,
    });

    // Versand-Historie
    const { error: insErr } = await supabase.from('talentone_versand').insert({
      job_id: job.id,
      empfaenger: recipient,
      betreff: '🚀 Deine Kampagne ist live!',
      gesendet_von: req.user?.email || null,
      typ: 'kampagne_live',
      inhalte: { bewerbungenUrl, customText: customText || null },
    });
    if (insErr) console.warn('[kampagne-live] Versand-Insert:', insErr.message);

    // Close-Note (best-effort)
    notifyKunde(kunde, `🚀 Kampagne live gemeldet am ${new Date().toLocaleDateString('de-DE')}${job?.stelle ? ` — Stelle: ${job.stelle}` : ''}`)
      .catch(err => console.warn('[kampagne-live close-note]', err.message));

    // Projekt automatisch auf 'live' setzen (best-effort). Zusätzlich:
    // start_phase1 = heute, ende_phase1 = heute + 30 Tage — der Live-Termin
    // ist der Anker, ab dem Phase 1 offiziell zählt.
    if (set_status_live && kunde?.id) {
      try {
        const { data: projekt } = await supabase
          .from('talentone_projekte').select('id,status,start_phase1,ende_phase1,geplanter_livegang').eq('kunde_id', kunde.id)
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (projekt) {
          const today   = new Date();
          const in30    = new Date(today.getTime() + 30 * 86400000);
          const iso = d => d.toISOString().slice(0, 10);
          const patch = { updated_at: new Date().toISOString() };
          if (projekt.status !== 'live') patch.status = 'live';
          if (!projekt.start_phase1)     patch.start_phase1 = iso(today);
          if (!projekt.ende_phase1)      patch.ende_phase1  = iso(in30);
          // Plan=Ist beim Livegang: nur befüllen, wenn noch kein Plan-Datum gesetzt wurde
          // (manuell gesetzte geplanter_livegang werden NIE überschrieben).
          if (!projekt.geplanter_livegang) patch.geplanter_livegang = iso(today);
          if (Object.keys(patch).length > 1) {
            await supabase.from('talentone_projekte').update(patch).eq('id', projekt.id);
            console.log(`[kampagne-live] Projekt ${projekt.id.slice(0,8)} → status=live, phase1=${patch.start_phase1 || 'unverändert'}–${patch.ende_phase1 || 'unverändert'}`);
          }
        }
      } catch (err) { console.warn('[kampagne-live] Status-Update:', err.message); }
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[kampagne-live]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/export/kampagne-pause  body: { to?, customText? }
   Meldet dem Kunden „Kampagne aufgrund technischer Probleme pausiert" (Du-Form).
   Setzt am ersten Projekt des Kunden status='pausiert' + pausiert_seit=heute.
   Schreibt einen automatischen Kommentar ins Projekt: „⏸️ Pausen-Mail an Kunden
   gesendet am {Datum} (technische Probleme)". */
router.post('/jobs/:id/export/kampagne-pause', async (req, res) => {
  const { to, customText } = req.body || {};
  try {
    const { job, kunde } = await loadFullJob(req.params.id);
    const recipient = (to || kunde?.email || '').trim();
    if (!recipient) return res.status(400).json({ error: 'Kunden-E-Mail fehlt.' });

    await sendKampagnePauseMail({
      to: recipient,
      kunde,
      job,
      ansprechpartner: kunde?.ansprechpartner,
      customText,
    });

    // Versand-Historie
    await supabase.from('talentone_versand').insert({
      job_id: job.id,
      empfaenger: recipient,
      betreff: '⏸ Deine Kampagne ist kurz pausiert',
      gesendet_von: req.user?.email || null,
      typ: 'kampagne_pause',
      inhalte: { customText: customText || null },
    });

    // Close-Note (best-effort)
    notifyKunde(kunde, `⏸️ Kampagne pausiert (technische Probleme) — Mail an Kunden am ${new Date().toLocaleDateString('de-DE')}`)
      .catch(err => console.warn('[kampagne-pause close-note]', err.message));

    // Projekt: status=pausiert, pausiert_seit=heute + Kommentar
    let projektId = null;
    if (kunde?.id) {
      try {
        const { data: projekt } = await supabase
          .from('talentone_projekte').select('id').eq('kunde_id', kunde.id)
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (projekt) {
          projektId = projekt.id;
          const iso = new Date().toISOString().slice(0, 10);
          await supabase.from('talentone_projekte').update({
            status: 'pausiert',
            pausiert_seit: iso,
            updated_at: new Date().toISOString(),
          }).eq('id', projekt.id);
          const dateDe = new Date().toLocaleDateString('de-DE');
          await supabase.from('talentone_kommentare').insert({
            projekt_id: projekt.id,
            autor:      req.user?.email || 'System',
            text:       `⏸️ Pausen-Mail an Kunden gesendet am ${dateDe} (technische Probleme)`,
            quelle:     'system',
          });
        }
      } catch (err) { console.warn('[kampagne-pause] Projekt-Update:', err.message); }
    }

    res.json({ ok: true, projekt_id: projektId });
  } catch (err) {
    console.error('[kampagne-pause]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/export/entwurf-reminder  body: { to?, customText? }
   Manueller Reminder an den Kunden, wenn er noch nicht auf die letzten
   Entwuerfe reagiert hat. Setzt keinen Status, aendert nichts am Review —
   loggt nur in talentone_versand (typ=entwurf_reminder). */
router.post('/jobs/:id/export/entwurf-reminder', async (req, res) => {
  const { to, customText } = req.body || {};
  try {
    const { job, kunde } = await loadFullJob(req.params.id);
    const recipient = (to || kunde?.email || '').trim();
    if (!recipient) return res.status(400).json({ error: 'Kunden-E-Mail fehlt.' });

    // Interner Empfänger/Testkunde: Testmail, zählt im Wächter nicht als Kunden-Erinnerung.
    const intern = istInternerVersand(recipient, kunde);
    // Review-Token sicherstellen (fuer den Freigabe-Button)
    const token = intern ? job.review_token : await ensureReviewToken(job.id, job.review_token);
    const reviewUrl = `${getPublicBaseUrl(kunde?.agentur)}/${token ? `review/${token}` : 'review-test'}`;

    await sendEntwurfReminder({
      kunde,
      job,
      to: recipient,
      ansprechpartner: kunde?.ansprechpartner,
      reviewUrl, customText,
      agentur: kunde?.agentur,
    });

    // Versand-Historie
    await supabase.from('talentone_versand').insert({
      job_id: job.id,
      empfaenger: recipient,
      betreff: 'Kurze Erinnerung: deine Entwürfe warten auf Freigabe',
      gesendet_von: req.user?.email || null,
      typ: intern ? TYP_TESTMAIL : 'entwurf_reminder',
      inhalte: { customText: customText || null, review_url: reviewUrl },
    });

    // Close-Note (best-effort)
    if (!intern) notifyKunde(kunde, `🔔 Entwurfs-Reminder an Kunden gesendet am ${new Date().toLocaleDateString('de-DE')}`)
      .catch(err => console.warn('[entwurf-reminder close-note]', err.message));

    res.json({ ok: true });
  } catch (err) {
    console.error('[entwurf-reminder]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/export/review-manuell
   body: { status: 'freigegeben'|'aenderungen', notiz?: string }
   Team setzt das Review-Ergebnis eigenhaendig, weil der Kunde anderweitig
   geantwortet hat (Telefon/Mail). Verhindert weitere 7-Tage-Reminder,
   loest denselben Projekt-Sync + Auto-Kommentar aus wie ein normales
   Public-Review-Ergebnis. */
router.post('/jobs/:id/export/review-manuell', async (req, res) => {
  const { status, notiz } = req.body || {};
  if (!['freigegeben', 'aenderungen'].includes(status)) {
    return res.status(400).json({ error: 'status muss "freigegeben" oder "aenderungen" sein.' });
  }
  try {
    const { data: job } = await supabase.from('talentone_jobs')
      .select('id, kunde_id, stelle').eq('id', req.params.id).maybeSingle();
    if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });

    const { data: kunde } = await supabase.from('talentone_kunden')
      .select('id, firmenname, agentur, close_lead_id, email').eq('id', job.kunde_id).maybeSingle();

    // Aktuelle (hoechste) Entwurfs-Runde suchen — dieser Pfad gehört zum Entwurfs-Flow.
    const { data: existing } = await supabase
      .from('talentone_reviews').select('id, runde').eq('job_id', job.id).eq('kontext', 'entwurf')
      .order('runde', { ascending: false }).limit(1).maybeSingle();

    const patch = {
      status,
      manuell_beantwortet: true,
      manuell_notiz: notiz?.toString().trim() || null,
      reminder_intern_gesendet_at: null, // Reset: neue Runde bekaeme neue Reminder
    };

    let savedReview;
    if (existing) {
      const { data, error } = await supabase.from('talentone_reviews')
        .update(patch).eq('id', existing.id).select().single();
      if (error) return res.status(500).json({ error: error.message });
      savedReview = data;
    } else {
      const { data, error } = await supabase.from('talentone_reviews')
        .insert({ job_id: job.id, token: randomUUID(), ...patch }).select().single();
      if (error) return res.status(500).json({ error: error.message });
      savedReview = data;
    }

    // Projekt-Kommentar + Status-Update (best-effort)
    (async () => {
      try {
        const { data: projekt } = await supabase
          .from('talentone_projekte').select('id, status')
          .eq('kunde_id', kunde?.id)
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (!projekt) return;

        const datum = new Date().toLocaleDateString('de-DE');
        const label = status === 'freigegeben' ? 'Freigabe' : 'Änderungswünsche';
        const notizPart = notiz ? `\n\nNotiz: ${notiz}` : '';
        await supabase.from('talentone_kommentare').insert({
          projekt_id: projekt.id,
          autor: 'Kundenfeedback (manuell)',
          text: `✓ Kunde hat manuell geantwortet: ${label} — ${datum}${notizPart}`,
          quelle: 'review',
        });

        // Kanban-Automatik. Live-Kampagne bleibt live — nur Sub-Status steuern,
        // damit eine laufende Kampagne nicht in "Feedbackschleife" zurückfällt.
        if (projekt.status === 'live') {
          const p = { updated_at: new Date().toISOString() };
          if (status === 'freigegeben') { p.update_feedback_status = null; p.update_feedback_seit = null; }
          else if (status === 'aenderungen') { p.update_feedback_status = 'ueberarbeitung'; p.update_feedback_seit = new Date().toISOString(); }
          await supabase.from('talentone_projekte').update(p).eq('id', projekt.id);
        } else {
          let newStatus = null;
          if (status === 'freigegeben') newStatus = 'go';
          if (status === 'aenderungen') newStatus = 'feedbackschleife';
          if (newStatus && newStatus !== projekt.status) {
            await supabase.from('talentone_projekte')
              .update({ status: newStatus, updated_at: new Date().toISOString() })
              .eq('id', projekt.id);
          }
        }

        // Close-Note (best-effort)
        if (kunde) {
          const noteText = status === 'freigegeben'
            ? `✅ Kunde hat Entwürfe freigegeben (manuell — anderweitig geantwortet) am ${datum}${notiz ? ` · Notiz: ${notiz}` : ''}`
            : `📝 Kunde hat Änderungswünsche gesendet (manuell — anderweitig geantwortet) am ${datum}${notiz ? ` · Notiz: ${notiz}` : ''}`;
          notifyKunde(kunde, noteText).catch(err => console.warn('[review-manuell close-note]', err.message));
        }
      } catch (err) { console.warn('[review-manuell sync]', err.message); }
    })();

    res.json({ ok: true, review: savedReview });
  } catch (err) {
    console.error('[review-manuell]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* GET /api/termine/config — Frontend-Katalog aller Termin-Arten */
router.get('/termine/config', (req, res) => {
  const cfg = {};
  for (const [key, t] of Object.entries(TERMINE)) {
    cfg[key] = {
      label: t.label, subject: t.subject, intro: t.intro, intro_sie: t.intro_sie || t.intro,
      personen: [
        ...(t.daniel   ? [{ key: 'daniel',   label: 'Daniel' }] : []),
        ...(t.johannes ? [{ key: 'johannes', label: 'Johannes' }] : []),
      ],
    };
  }
  res.json({ termine: cfg });
});

/* POST /api/jobs/:id/export/termin-einladung
   body: { terminKey, personKey, to?, subject?, customText? } */
router.post('/jobs/:id/export/termin-einladung', async (req, res) => {
  const { terminKey, personKey, to, subject, customText } = req.body || {};
  const meta = getTerminMeta(terminKey, personKey);
  if (!meta) return res.status(400).json({ error: 'Ungültige Termin-Kombination.' });

  try {
    const { job, kunde } = await loadFullJob(req.params.id);
    const recipient = (to || kunde?.email || '').trim();
    if (!recipient) return res.status(400).json({ error: 'Empfänger-E-Mail fehlt.' });

    // Betreff aus editierbarer Vorlage (termin_<key>), sonst termine.js-Default.
    const terminBetreff = subject || (await renderEmail(`termin_${terminKey}`, kunde))?.subject || meta.subject;

    await sendTerminEinladung({
      kunde,
      to: recipient,
      ansprechpartner: kunde?.ansprechpartner,
      agentur: kunde?.agentur,
      subject: terminBetreff,
      calLink: meta.url,
      customText,
      personLabel: meta.personLabel,
    });

    await supabase.from('talentone_versand').insert({
      job_id: job.id,
      empfaenger: recipient,
      betreff: terminBetreff,
      gesendet_von: req.user?.email || null,
      typ: 'termin_einladung',
      inhalte: {
        terminKey, personKey, cal_link: meta.url,
        label: meta.label, personLabel: meta.personLabel,
        customText: customText || null,
      },
    });

    // Projekt-Kommentar (best-effort)
    if (kunde?.id) {
      (async () => {
        try {
          const { data: projekt } = await supabase.from('talentone_projekte')
            .select('id').eq('kunde_id', kunde.id)
            .order('created_at', { ascending: false }).limit(1).maybeSingle();
          if (projekt) {
            await supabase.from('talentone_kommentare').insert({
              projekt_id: projekt.id,
              autor: req.user?.email || 'System',
              text: `📅 Termin-Einladung (${meta.label}, bei ${meta.personLabel}) an Kunden gesendet`,
              quelle: 'system',
            });
          }
        } catch (err) { console.warn('[termin-einladung projekt-kommentar]', err.message); }
      })();
    }

    // Close-Note (best-effort)
    notifyKunde(kunde, `📅 Termin-Einladung (${meta.label}) an Kunden gesendet am ${new Date().toLocaleDateString('de-DE')}`)
      .catch(err => console.warn('[termin-einladung close-note]', err.message));

    res.json({ ok: true });
  } catch (err) {
    console.error('[termin-einladung]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/kunden/:id/termin-einladung — analog fuer den KundeDetail-Weg
   (kein Job-Kontext noetig). Loggt ohne job_id. */
router.post('/kunden/:id/termin-einladung', async (req, res) => {
  const { terminKey, personKey, to, subject, customText } = req.body || {};
  const meta = getTerminMeta(terminKey, personKey);
  if (!meta) return res.status(400).json({ error: 'Ungültige Termin-Kombination.' });

  try {
    const { data: kunde } = await supabase.from('talentone_kunden')
      .select('*').eq('id', req.params.id).maybeSingle();
    if (!kunde) return res.status(404).json({ error: 'Kunde nicht gefunden.' });
    const recipient = (to || kunde.email || '').trim();
    if (!recipient) return res.status(400).json({ error: 'Empfänger-E-Mail fehlt.' });

    const terminBetreff = subject || (await renderEmail(`termin_${terminKey}`, kunde))?.subject || meta.subject;

    await sendTerminEinladung({
      kunde,
      to: recipient,
      ansprechpartner: kunde.ansprechpartner,
      agentur: kunde.agentur,
      subject: terminBetreff,
      calLink: meta.url,
      customText,
      personLabel: meta.personLabel,
    });

    // Projekt-Kommentar + Versand-Historie (falls es ein Projekt gibt) — best-effort.
    // Historie am erstbesten Job, damit sie im Export-Tab sichtbar wird.
    const { data: firstJob } = await supabase.from('talentone_jobs')
      .select('id').eq('kunde_id', kunde.id).order('created_at', { ascending: true }).limit(1).maybeSingle();
    if (firstJob) {
      await supabase.from('talentone_versand').insert({
        job_id: firstJob.id,
        empfaenger: recipient,
        betreff: terminBetreff,
        gesendet_von: req.user?.email || null,
        typ: 'termin_einladung',
        inhalte: {
          terminKey, personKey, cal_link: meta.url,
          label: meta.label, personLabel: meta.personLabel,
          customText: customText || null,
        },
      });
    }
    (async () => {
      try {
        const { data: projekt } = await supabase.from('talentone_projekte')
          .select('id').eq('kunde_id', kunde.id)
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (projekt) {
          await supabase.from('talentone_kommentare').insert({
            projekt_id: projekt.id,
            autor: req.user?.email || 'System',
            text: `📅 Termin-Einladung (${meta.label}, bei ${meta.personLabel}) an Kunden gesendet`,
            quelle: 'system',
          });
        }
      } catch (err) { console.warn('[kunde/termin-einladung projekt-kommentar]', err.message); }
    })();

    notifyKunde(kunde, `📅 Termin-Einladung (${meta.label}) an Kunden gesendet am ${new Date().toLocaleDateString('de-DE')}`)
      .catch(err => console.warn('[kunde/termin-einladung close-note]', err.message));

    res.json({ ok: true });
  } catch (err) {
    console.error('[kunde/termin-einladung]', err.message);
    res.status(503).json({ error: err.message });
  }
});

/* POST /api/jobs/:id/export/review-reset
   Team-Aktion: Kunde hat versehentlich freigegeben oder moechte doch
   noch kommentieren. Legt eine frische offene Runde an (runde = max+1),
   ohne dass wir neu senden muessen. Der Kunde sieht beim naechsten
   Oeffnen der Review-URL wieder das Formular. */
router.post('/jobs/:id/export/review-reset', async (req, res) => {
  try {
    const { data: job } = await supabase.from('talentone_jobs')
      .select('id, kunde_id, review_token').eq('id', req.params.id).maybeSingle();
    if (!job) return res.status(404).json({ error: 'Job nicht gefunden.' });

    // Aktueller Review-Stand
    const { data: latest } = await supabase.from('talentone_reviews')
      .select('id, runde, status').eq('job_id', job.id)
      .order('runde', { ascending: false }).limit(1).maybeSingle();
    const neueRundeNr = (Number(latest?.runde) || 0) + 1;

    // review_token sicherstellen
    let token = job.review_token;
    if (!token) {
      const { randomUUID } = await import('node:crypto');
      token = randomUUID();
      await supabase.from('talentone_jobs').update({ review_token: token }).eq('id', job.id);
    }

    // Neue offene Runde einfuegen
    const { data: created, error } = await supabase.from('talentone_reviews').insert({
      job_id: job.id, token, status: 'offen',
      kommentare: null, kommentare_snapshot: null,
      runde: neueRundeNr,
    }).select().single();
    if (error) return res.status(500).json({ error: error.message });

    // Kanban-Projekt zurueck auf 'feedbackschleife' setzen, falls es
    // auf 'go' stand — damit der Wechsel sichtbar ist.
    (async () => {
      try {
        const { data: kunde } = await supabase.from('talentone_kunden')
          .select('id, close_lead_id, email').eq('id', job.kunde_id).maybeSingle();
        const { data: projekt } = await supabase.from('talentone_projekte')
          .select('id, status').eq('kunde_id', job.kunde_id)
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (projekt && projekt.status === 'go') {
          await supabase.from('talentone_projekte')
            .update({ status: 'feedbackschleife', updated_at: new Date().toISOString() })
            .eq('id', projekt.id);
        }
        if (projekt) {
          await supabase.from('talentone_kommentare').insert({
            projekt_id: projekt.id,
            autor: req.user?.email || 'System',
            text: `🔓 Kommentierung wieder freigeschaltet (Runde ${neueRundeNr}) — Kunde kann erneut Feedback geben.`,
            quelle: 'system',
          });
        }
        if (kunde) {
          notifyKunde(kunde, `🔓 Kommentierung wieder freigeschaltet (Runde ${neueRundeNr}) am ${new Date().toLocaleDateString('de-DE')}`)
            .catch(err => console.warn('[review-reset close-note]', err.message));
        }
      } catch (err) { console.warn('[review-reset sync]', err.message); }
    })();

    res.json({ ok: true, review: created });
  } catch (err) {
    console.error('[review-reset]', err.message);
    res.status(500).json({ error: err.message });
  }
});

export default router;

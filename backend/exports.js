// Export-Helpers: ZIP-Stream der Creatives, PDF-Generator für Ad-Copies,
// Anschreiben-Vorschlag via Claude, Mail-Versand via Resend mit eingebetteten Bildern.

import archiver from 'archiver';
import PDFDocument from 'pdfkit';
import { existsSync } from 'node:fs';

// PDFKit-Standardschriften (Helvetica, WinAnsi) haben keine polnischen Glyphen
// (ą ę ś ć ź ż ń). Für Sprachvarianten eine Unicode-TTF einbetten: im Container
// ttf-freefont (FreeSans), lokal macOS-Arial; sonst Helvetica (nur DE sicher).
const UNICODE_FONT = [
  ['/usr/share/fonts/freefont/FreeSans.otf', '/usr/share/fonts/freefont/FreeSansBold.otf'],
  ['/usr/share/fonts/freefont/FreeSans.ttf', '/usr/share/fonts/freefont/FreeSansBold.ttf'],
  ['/usr/share/fonts/TTF/FreeSans.ttf', '/usr/share/fonts/TTF/FreeSansBold.ttf'],
  ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf'],
].find(([r, b]) => existsSync(r) && existsSync(b)) || null;
import { callClaudeWithRetry, parseJsonContent } from './claude.js';
import { fetchAsBuffer } from './storage.js';
import { supabase } from './supabase.js';
import { stableAnhaengeForBewerbung } from './anhaenge.js';
import { getBranding, getMailFrom, getMailReplyTo, getPublicBaseUrl } from './branding.js';

import { getInternalBcc, MAIL_BRAND_LOGOS, MAIL_BRAND_ABSENDER, mitAbsendername } from './mail.js';
import { anrede, t, anredePromptHinweis, stripLeadingGreeting } from './anrede.js';
import { renderEmail } from './email-templates.js';
import { bewerbungsEmpfaenger, parseEmpfaenger, ladeVollstaendigenJob } from './bewerbungs-empfaenger.js';

// Früher Jessica (Vorqualifizierung) — Adresse existiert nicht mehr, daher kein Extra-BCC.
const VORQUAL_BCC = null;

const CLAUDE_MODEL = 'claude-sonnet-4-6';
const RESEND_API = 'https://api.resend.com/emails';

export { getBranding };

const STYLE_LABEL = {
  emotional: 'Emotional / Story',
  benefit:   'Benefit-fokussiert',
  kompakt:   'Knackig / Hook',
};

const FORMAT_LABEL = {
  quadrat: '1x1',
  feed:    '4x5',
  story:   '9x16',
};

export function sanitizeFilename(s = '') {
  return String(s)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'datei';
}

/* ───────────────────── ZIP der Creatives ───────────────────── */

// Streamt ein ZIP direkt in res. job + kunde nur für Filenames + Naming.
export async function streamCreativesZip(res, { job, kunde, creatives }) {
  const firma = sanitizeFilename(kunde?.firmenname || 'Kunde');
  const jobName = sanitizeFilename(job?.stelle || 'Stelle');
  const zipName = `${firma}_${jobName}_creatives.zip`;

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('error', err => {
    console.error('[zip]', err.message);
    if (!res.headersSent) res.status(500).json({ error: err.message });
    else res.destroy(err);
  });
  archive.pipe(res);

  // Pro Format: zähle hoch, sodass Filenames eindeutig sind
  const counts = {};
  for (const c of creatives) {
    if (!c.bild_url) continue;
    try {
      const { buffer, contentType } = await fetchAsBuffer(c.bild_url);
      const fmtLabel = FORMAT_LABEL[c.format] || c.format || 'creative';
      counts[fmtLabel] = (counts[fmtLabel] || 0) + 1;
      const idx = counts[fmtLabel];
      let ext = 'png';
      if (c.typ === 'video') ext = 'mp4';
      else if (contentType?.includes('jpeg')) ext = 'jpg';
      else if (contentType?.includes('webp')) ext = 'webp';
      const filename = `${firma}_${jobName}_${fmtLabel}_${idx}.${ext}`;
      archive.append(buffer, { name: filename });
    } catch (err) {
      console.warn(`[zip] ${c.id} skip: ${err.message}`);
    }
  }

  await archive.finalize();
}

/* ───────────────────── PDF der Ad-Copies ───────────────────── */

export async function streamAdCopiesPdf(res, { job, kunde, adcopies }) {
  const firma = sanitizeFilename(kunde?.firmenname || 'Kunde');
  const jobName = sanitizeFilename(job?.stelle || 'Stelle');
  const pdfName = `${firma}_${jobName}_AdCopies.pdf`;

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${pdfName}"`);

  // PDFKit setup
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 56, bottom: 56, left: 56, right: 56 },
    info: {
      Title: `${kunde?.firmenname || ''} — ${job?.stelle || ''} Ad-Copies`,
      Author: 'TalentOne Inside',
    },
  });
  doc.pipe(res);

  // Logo wenn vorhanden
  if (kunde?.logo_url) {
    try {
      const { buffer } = await fetchAsBuffer(kunde.logo_url);
      doc.image(buffer, 56, 50, { fit: [60, 60] });
    } catch (err) {
      console.warn('[pdf] Logo skip:', err.message);
    }
  }

  // Header
  doc.moveDown(0.5);
  doc.font('Helvetica-Bold').fontSize(22).fillColor('#0a0a0a')
    .text(kunde?.firmenname || 'Kunde', 130, 56);
  doc.font('Helvetica').fontSize(14).fillColor('#5a5955')
    .text(job?.stelle || 'Stelle', 130, 84);
  if (job?.region) {
    doc.fontSize(11).fillColor('#9a9994').text(job.region, 130, 105);
  }

  // Trennlinie
  doc.moveTo(56, 140).lineTo(540, 140).strokeColor('#ececea').lineWidth(1).stroke();
  doc.y = 160;

  // Pro Style ein Block
  // Je Sprache (DE zuerst, dann Sprachvarianten wie PL) ein Durchlauf in Stil-Reihenfolge.
  const SPRACH_LABEL = { de: '', pl: ' · Polnisch (PL)' };
  const sprachen = [...new Set(['de', ...adcopies.map(a => a.sprache || 'de')])];
  const sorted = sprachen.flatMap(sp => ['emotional', 'benefit', 'kompakt']
    .map(s => adcopies.find(a => a.stil === s && (a.sprache || 'de') === sp))
    .filter(Boolean));
  for (const a of sorted) {
    if (doc.y > 720) doc.addPage();
    const uni = (a.sprache || 'de') !== 'de' && UNICODE_FONT;
    doc.font(uni ? UNICODE_FONT[1] : 'Helvetica-Bold').fontSize(12).fillColor('#0a0a0a')
      .text(`${STYLE_LABEL[a.stil] || a.stil}${SPRACH_LABEL[a.sprache || 'de'] || ''}`, { lineGap: 4 });
    doc.moveDown(0.4);
    doc.font(uni ? UNICODE_FONT[0] : 'Helvetica').fontSize(11).fillColor('#2a2a2a')
      .text(a.text || '', { lineGap: 4, paragraphGap: 6 });
    doc.moveDown(1.4);
  }

  // Footer
  const pageHeight = doc.page.height;
  doc.fontSize(9).fillColor('#9a9994')
    .text('Made with ❤️ by TalentOne · talent-one.de',
      56, pageHeight - 42, { align: 'center', width: 484 });

  doc.end();
}

/* ───────────────────── Anschreiben-Vorschlag (Claude) ───────────────────── */

export async function generateAnschreibensVorschlag(job, kunde, { neueRunde = false, runde = 2 } = {}) {
  const brand = getBranding(kunde?.agentur);
  // Anrede-Form kommt vom Kunden — vorher stand hier fest "Sie-Anrede", waehrend
  // das Mail-Template duzt. Genau daraus entstand die Mischform
  // ("Deine Entwuerfe" + "schicken wir Ihnen").
  // Runden-bewusst: bei einer Folgerunde (nach Kunden-Feedback) darf NICHT mehr
  // "hier sind die ersten Entwürfe" stehen, sondern "überarbeitet nach Feedback".
  const kontextSatz = neueRunde
    ? `dem wir die ÜBERARBEITETEN Recruiting-Kampagnen-Entwürfe im Review-Link zeigen — das ist Runde ${runde} (aktualisierte Bilder, Texte, Bewerbungs-Funnel, Review-Link zum erneuten Kommentieren/Freigeben).`
    : `dem wir die ersten Recruiting-Kampagnen-Entwürfe schicken (Bilder, Texte, Bewerbungs-Funnel, Review-Link zum Kommentieren).`;
  // Bei Folgerunden steht das "Danke fürs Feedback / wir haben überarbeitet" bereits
  // als Intro-Zeile VOR diesem Anschreiben (Vorlage entwurf_neue_runde) — hier also
  // NICHT erneut danken und NICHT "die ersten Entwürfe" schreiben, sonst Widerspruch.
  const ersterSatz = neueRunde
    ? `- Erster Satz: verweise darauf, dass im Review-Link die AKTUALISIERTEN/überarbeiteten Entwürfe liegen. Schreibe NICHT "die ersten Entwürfe" und bedanke dich NICHT erneut fürs Feedback (das steht schon in der Zeile davor).`
    : `- Erster Satz: hier sind die ersten Entwürfe zur Stelle`;
  const feedbackSatz = neueRunde
    ? `- Bitte, nochmal draufzuschauen und freizugeben oder weitere Änderungswünsche zu schicken`
    : `- Bitte um Feedback / Änderungswünsche`;
  const prompt = `Du schreibst eine kurze, professionelle Mail von der Agentur "${brand.name}" an einen Kunden, ${kontextSatz} Sprache: Deutsch, ${anredePromptHinweis(kunde)} (keine Floskeln wie "Sehr geehrte Damen und Herren").

WICHTIG: Verwende durchgängig NUR diese eine Anredeform — niemals mischen.
Beginne NICHT mit einer Grußzeile/Anrede (die "${anrede(kunde)},"-Zeile wird separat davorgesetzt) und ende NICHT mit einer Grußformel/Signatur. Starte direkt mit dem ersten inhaltlichen Satz (kleingeschrieben, als Fortsetzung nach der Anrede).

Kontext:
- Kunde: ${kunde?.firmenname || '-'}
- Ansprechpartner: ${kunde?.ansprechpartner || '-'}
- Stelle: ${job?.stelle || '-'}

Schreibe 3-4 Sätze Anschreiben:
${ersterSatz}
- Was drin ist (Bilder + Texte + Funnel-Link), kurz
${feedbackSatz}
- Freundlicher Abschluss-Satz

NUR JSON zurück, keine Markdown-Backticks:
{ "text": "<dein Anschreiben>" }`;

  const data = await callClaudeWithRetry({
    model: CLAUDE_MODEL,
    max_tokens: 600,
    messages: [{ role: 'user', content: prompt }],
  });
  const parsed = parseJsonContent(data);
  return (parsed.text || '').trim();
}

/* ───────────────────── Bewerbungs-Mail an Kunden ───────────────────── */

// Quelle-Label aus der TATSÄCHLICHEN Herkunft ableiten (raw-Payload), nicht aus
// dem generischen quelle='perspective', das der Ingest für alle Funnel setzt —
// sonst steht "PERSPECTIVE.CO" auch über Onepage-Einreichungen.
export function bewerbungQuelleLabel(bewerbung) {
  const raw = bewerbung?.raw;
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw?.data?.fields)) return 'Onepage';
    if (raw.funnelId || raw.profile || raw.values || raw.trackingVersion != null) return 'Perspective';
  }
  if (bewerbung?.quelle === 'funnel') return 'Funnel'; // interner Tool-Funnel
  return 'Bewerbungs-Funnel';                          // neutral, wenn Herkunft unklar
}

const SPRACH_ADJ = { pl: 'Polnischen', en: 'Englischen', ru: 'Russischen', uk: 'Ukrainischen', tr: 'Türkischen', ar: 'Arabischen', ro: 'Rumänischen' };
function sprachAdjektiv(code) { return SPRACH_ADJ[code] || code?.toUpperCase() || ''; }

export async function sendBewerbungsMail({ kunde, job, bewerbung, sheetUrl, eingegangenAm = null }) {
  if (!process.env.RESEND_API_KEY) {
    console.warn('[bewerbungs-mail] RESEND_API_KEY fehlt — überspringe.');
    return null;
  }
  // Diese Mail ist recruiting-spezifisch („Neue Bewerbung", Bewerberliste).
  // Neukundengewinnung läuft über talentone_anfragen → sendAnfrageMail (neutral).
  // Defensive Absicherung: NIE den Bewerbungs-Wortlaut an einen Neukunden-Job
  // senden (lieber keine Mail als die falsche).
  if (job?.projekttyp === 'neukundengewinnung') {
    console.warn(`[bewerbungs-mail] Neukunden-Job ${job?.id || '?'} — Bewerbungs-Mail übersprungen (Anfragen laufen über sendAnfrageMail).`);
    return null;
  }
  // Bei nachträglichem/erneutem Versand transparent das Original-Eingangsdatum
  // zeigen (dezent), damit der Kunde das Timing versteht. Kein Fehler-Hinweis.
  let eingegangenLabel = null;
  if (eingegangenAm) {
    try {
      eingegangenLabel = new Date(eingegangenAm).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
    } catch { eingegangenLabel = null; }
  }
  // Reduzierte Stellen-Objekte (z. B. Multi-Stellen-Pfad ?kunde_id) nachladen,
  // damit bewerbung_email, bewerbungen_token usw. sicher vorhanden sind.
  job = await ladeVollstaendigenJob(job);
  const recipients = bewerbungsEmpfaenger(job, kunde);
  console.log(`[bewerbungs-mail] job=${job?.id || '-'} Empfänger: ${recipients.join(', ') || '—'} (Quelle: ${parseEmpfaenger(job?.bewerbung_email).length ? 'Stelle' : 'Kunde'})`);
  if (recipients.length === 0) {
    console.warn('[bewerbungs-mail] Kein gültiger Empfänger — überspringe.');
    return null;
  }

  const brand = getBranding(kunde?.agentur);
  const isKo = !!bewerbung?.ko_kriterium;
  const stelle = escape(job?.stelle || 'Stelle');
  const region = escape(job?.region || '');
  const name = escape(bewerbung?.name || 'Unbekannt');
  const email = escape(bewerbung?.email || '');
  const telefon = escape(bewerbung?.telefon || '');
  const quelle = bewerbungQuelleLabel(bewerbung);

  const antworten = Array.isArray(bewerbung?.antworten) ? bewerbung.antworten : [];
  // Fremdsprachiger Funnel: deutsche Fassung zeigen, darunter klein das Original.
  const deFassung = (bewerbung?.sprache && bewerbung.sprache !== 'de' && Array.isArray(bewerbung?.uebersetzung?.antworten)
    && bewerbung.uebersetzung.antworten.length === antworten.length) ? bewerbung.uebersetzung.antworten : null;
  const txt = (v) => escape(typeof v === 'object' && v !== null ? JSON.stringify(v) : (v || '—'));
  const antwortenHtml = antworten.length === 0 ? '' : `
<h2 style="font-size:14px;font-weight:700;color:#0a0a0a;margin:24px 0 10px;">Antworten${deFassung ? ` <span style="font-size:11px;font-weight:600;color:#5a5955;">(aus dem Polnischen übersetzt)</span>`.replace('Polnischen', sprachAdjektiv(bewerbung.sprache)) : ''}</h2>
<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
${antworten.map((orig, i) => {
  const a = deFassung ? { ...orig, ...deFassung[i], ko: orig?.ko === true || deFassung[i]?.ko === true } : orig;
  const koAntwort = a?.ko === true;
  const antwortText = txt(a.antwort);
  const zeigeOriginal = deFassung && (String(orig?.frage_text ?? '') !== String(a.frage_text ?? '') || String(orig?.antwort ?? '') !== String(a.antwort ?? ''));
  const originalHtml = zeigeOriginal
    ? `<div style="font-size:11px;font-weight:400;color:#8a8984;margin-top:3px;">Original: ${escape(orig?.frage_text || '')} — ${txt(orig?.antwort)}</div>` : '';
  return `
  <tr>
    <td style="padding:8px 0;border-bottom:1px solid #ececea;font-size:12px;${koAntwort ? 'color:#a15c00;font-weight:600;' : 'color:#5a5955;'}width:45%;vertical-align:top;">${escape(a.frage_text || a.frage_id || '—')}</td>
    <td style="padding:8px 0;border-bottom:1px solid #ececea;font-size:13px;font-weight:500;${koAntwort ? 'color:#a15c00;' : 'color:#0a0a0a;'}">${koAntwort ? '⚠️ ' : ''}${antwortText}${koAntwort ? ' <span style="font-size:11px;font-weight:700;">(KO)</span>' : ''}${originalHtml}</td>
  </tr>`;
}).join('')}
</table>`;

  // Bei gerissenem Muss-Kriterium: KEINE „melde dich zeitnah"-Aufforderung,
  // sondern der Hinweis, dass die Vorqualifizierung zuerst prüft.
  const vorqualHinweis = job?.vorqualifizierung
    ? 'Unsere telefonische Vorqualifizierung prüft die Bewerbung zuerst — bitte noch nicht selbst kontaktieren.'
    : 'Bitte vor einer Kontaktaufnahme prüfen, ob die Bewerbung trotz KO-Kriterium relevant ist.';
  const koWarning = isKo ? `
<div style="margin:20px 0;padding:14px 16px;background:#fff3cd;border:1px solid #f2d76b;border-left:4px solid #d4a800;border-radius:8px;font-size:13px;color:#5a4a00;">
  ⚠️ <strong>Achtung:</strong> Der Bewerber hat ein KO-Kriterium ausgelöst und erfüllt damit nicht alle Anforderungen dieser Stelle.<br>
  <span style="display:inline-block;margin-top:6px;">${escape(vorqualHinweis)}</span>
</div>` : '';

  // Bewerberlisten-Link IMMER bauen — auch wenn der Aufrufer ein reduziertes Job-
  // Objekt ohne bewerbungen_token übergibt (Multi-Stellen-/Fallback-Ingest-Pfad):
  // dann den Token per job.id nachladen. So kann die Mail-Variante nie wieder ohne
  // Link rausgehen (identischer Link wie im klassischen Pfad: /bewerbungen/<token>).
  let bewerbungenToken = job?.bewerbungen_token || null;
  if (!bewerbungenToken && job?.id) {
    try {
      const { data: jobRow } = await supabase.from('talentone_jobs')
        .select('bewerbungen_token').eq('id', job.id).maybeSingle();
      bewerbungenToken = jobRow?.bewerbungen_token || null;
    } catch (err) { console.warn('[bewerbungs-mail] token-nachladen fehlgeschlagen:', err.message); }
  }
  const publicBase = getPublicBaseUrl(kunde?.agentur);
  // B2: Kunden-Mail führt ins Portal-Dashboard mit Hinweis-Karte zur neuen Bewerbung.
  let portalToken = kunde?.portal_token || null;
  if (!portalToken && kunde?.id) {
    try { const { data: kRow } = await supabase.from('talentone_kunden').select('portal_token').eq('id', kunde.id).maybeSingle(); portalToken = kRow?.portal_token || null; }
    catch (err) { console.warn('[bewerbungs-mail] portal_token-nachladen:', err.message); }
  }
  const bewerbungenUrl = portalToken
    ? `${publicBase}/portal/${portalToken}${bewerbung?.id ? `?bewerbung=${bewerbung.id}` : ''}`
    : (bewerbungenToken ? `${publicBase}/bewerbungen/${bewerbungenToken}` : null);

  // Datei-Anhänge (Lebenslauf o. Ä.) als STABILE Links — NIE eine rohe Signed URL
  // mit Ablauf, sondern der Download-Endpoint mit Portal-Token (frische Signed URL
  // erst beim Klick). Ohne Token kein auslieferbarer Kunden-Link → Anhänge weglassen.
  const anhaengeArr = bewerbungenToken
    ? stableAnhaengeForBewerbung(bewerbung?.anhaenge, {
        bewerbungId: bewerbung?.id, token: bewerbungenToken, base: publicBase,
      })
    : [];
  const anhaengeHtml = anhaengeArr.length === 0 ? '' : `
<h2 style="font-size:14px;font-weight:700;color:#0a0a0a;margin:24px 0 10px;">Anhänge</h2>
<table width="100%" cellpadding="0" cellspacing="0">
${anhaengeArr.map(a => `<tr><td style="padding:6px 0;font-size:13px;"><a href="${escape(a.url)}" target="_blank" rel="noreferrer" style="color:#0a0a0a;">📎 ${escape(a.dateiname || a.label || 'Datei')}</a></td></tr>`).join('')}
</table>`;

  const bewerbungenButtonHtml = bewerbungenUrl ? `
<table width="100%" cellpadding="0" cellspacing="0" style="margin-top:18px;">
  <tr><td align="center" style="padding:6px 0;">
    <a href="${escape(bewerbungenUrl)}" style="display:inline-block;background:${brand.accent};color:${brand.accentInk};text-decoration:none;font-weight:600;font-size:13px;padding:10px 22px;border-radius:100px;">📋 Alle Bewerbungen ansehen</a>
  </td></tr>
</table>` : '';

  const sheetHtml = sheetUrl ? `
<table width="100%" cellpadding="0" cellspacing="0" style="margin-top:10px;">
  <tr><td align="center" style="padding:6px 0;">
    <a href="${escape(sheetUrl)}" style="display:inline-block;background:#fafaf8;color:#0a0a0a;text-decoration:none;font-weight:600;font-size:13px;padding:10px 22px;border-radius:100px;border:1px solid #ececea;">📊 Google Sheet</a>
  </td></tr>
</table>` : '';

  const html = `<!doctype html>
<html lang="de"><body style="margin:0;padding:0;background:#f0efed;font-family:-apple-system,Helvetica,Arial,sans-serif;color:#0a0a0a;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f0efed;padding:32px 0;"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:14px;overflow:hidden;max-width:560px;width:100%;">
  <tr><td style="background:${brand.primary};padding:18px 28px;">
    ${brand.logoHtml}
  </td></tr>
  <tr><td style="padding:24px 28px 8px;">
    <p style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#9a9994;margin:0 0 8px;">Neue Bewerbung · ${quelle}</p>
    <h1 style="font-size:22px;font-weight:700;letter-spacing:-0.02em;margin:0 0 4px;color:#0a0a0a;">${name}</h1>
    <p style="font-size:13px;color:#5a5955;margin:0 0 6px;">für <strong>${stelle}</strong>${region ? ` · ${region}` : ''}</p>
    ${eingegangenLabel ? `<p style="font-size:12px;color:#9a9994;margin:0 0 6px;">Eingegangen am ${escape(eingegangenLabel)}</p>` : ''}
    ${koWarning}
  </td></tr>
  <tr><td style="padding:6px 28px 8px;">
    <h2 style="font-size:14px;font-weight:700;color:#0a0a0a;margin:14px 0 10px;">Kontakt</h2>
    <table width="100%" cellpadding="0" cellspacing="0">
      ${email ? `<tr><td style="padding:6px 0;font-size:12px;color:#5a5955;width:45%;">E-Mail</td><td style="padding:6px 0;font-size:13px;font-weight:500;"><a href="mailto:${email}" style="color:#0a0a0a;">${email}</a></td></tr>` : ''}
      ${telefon ? `<tr><td style="padding:6px 0;font-size:12px;color:#5a5955;">Telefon</td><td style="padding:6px 0;font-size:13px;font-weight:500;"><a href="tel:${telefon}" style="color:#0a0a0a;">${telefon}</a></td></tr>` : ''}
      ${(!email && !telefon) ? '<tr><td colspan="2" style="font-size:12px;color:#9a9994;font-style:italic;">Keine Kontaktdaten übermittelt.</td></tr>' : ''}
    </table>
    ${antwortenHtml}
    ${anhaengeHtml}
    ${bewerbungenButtonHtml}
    ${sheetHtml}
  </td></tr>
  <tr><td style="padding:18px 28px;background:#fafaf8;border-top:1px solid #ececea;text-align:center;">
    <p style="font-size:11px;color:#9a9994;margin:0;">${escape(brand.footer)} · <a href="${brand.websiteUrl}" style="color:#5a5955;text-decoration:none;border-bottom:1px dotted #c0bfba;">${escape(brand.websiteUrl.replace(/^https?:\/\//, ''))}</a></p>
  </td></tr>
</table></td></tr></table></body></html>`;

  const textParts = [
    `Neue Bewerbung für ${job?.stelle || 'die Stelle'}`,
    eingegangenLabel ? `Eingegangen am ${eingegangenLabel}` : '',
    isKo ? `\n⚠️ KO-Kriterium ausgelöst — Bewerber erfüllt nicht alle Anforderungen.\n${vorqualHinweis}` : '',
    `\nName: ${bewerbung?.name || '—'}`,
    `E-Mail: ${bewerbung?.email || '—'}`,
    `Telefon: ${bewerbung?.telefon || '—'}`,
  ];
  if (antworten.length > 0) {
    textParts.push('\nAntworten:');
    for (const a of antworten) {
      textParts.push(`  ${a.frage_text || '?'}: ${a.antwort || '—'}`);
    }
  }
  if (anhaengeArr.length > 0) {
    textParts.push('\nAnhänge:');
    for (const a of anhaengeArr) textParts.push(`  ${a.dateiname || a.label || 'Datei'}: ${a.url}`);
  }
  if (bewerbungenUrl) textParts.push(`\nAlle Bewerbungen: ${bewerbungenUrl}`);
  if (sheetUrl) textParts.push(`\nGoogle Sheet: ${sheetUrl}`);

  const _nameSuffix = bewerbung?.name ? ` — ${bewerbung.name}` : '';
  const _tplBew = await renderEmail('bewerber_benachrichtigung', kunde, { stelle: job?.stelle || 'Stelle', name_suffix: _nameSuffix });
  const subjekt = _tplBew?.subject || `Neue Bewerbung für ${job?.stelle || 'Stelle'}${_nameSuffix}`;
  // BCC: zentrale Empfänger + Jessica nur wenn Job mit telefonischer Vorqual läuft
  const extraBcc = job?.vorqualifizierung && VORQUAL_BCC ? [VORQUAL_BCC] : [];
  const response = await fetch(RESEND_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    body: JSON.stringify({
      from: getMailFrom(brand),
      to: recipients,
      bcc: getInternalBcc(extraBcc, recipients),
      reply_to: bewerbung?.email || getMailReplyTo(brand),
      subject: subjekt,
      html,
      text: textParts.join('\n'),
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Resend ${response.status}: ${body.slice(0, 300)}`);
  }
  return await response.json();
}

/*
 * Lädt eine bestehende Bewerbung per ID und verschickt AUSSCHLIESSLICH die
 * Kunden-Benachrichtigung (dieselbe Render-/Versandlogik wie im regulären Pfad,
 * inkl. KO-Kennzeichnung + Vorqual-Hinweis). KEIN Insert, KEIN Sheets-Sync,
 * keine sonstigen Downstream-Effekte. Genutzt vom Admin-Button „erneut senden"
 * und vom einmaligen Nachversand-Skript.
 *
 * Empfänger wie im Regelfall: pro Stelle konfigurierte `job.bewerbung_email`,
 * sonst Standard-Kundenmail. `eingegangenAm` (Default: Original-Eingang der
 * Bewerbung) blendet dezent das Datum ein — Transparenz bei Nachversand.
 */
export async function sendeBewerbungsMailAnKunden(bewerbungId, { eingegangenAm } = {}) {
  const { data: bew, error } = await supabase
    .from('talentone_bewerbungen').select('*').eq('id', bewerbungId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!bew) throw new Error(`Bewerbung ${bewerbungId} nicht gefunden.`);

  const job = bew.job_id
    ? (await supabase.from('talentone_jobs').select('*').eq('id', bew.job_id).maybeSingle()).data
    : null;
  if (!job) throw new Error(`Bewerbung ${bewerbungId} hat keinen zugeordneten Job — kein Empfänger ermittelbar.`);
  const kunde = job.kunde_id
    ? (await supabase.from('talentone_kunden').select('*').eq('id', job.kunde_id).maybeSingle()).data
    : null;
  const funnel = bew.funnel_id
    ? (await supabase.from('talentone_funnels').select('extern_sheet_url').eq('id', bew.funnel_id).maybeSingle()).data
    : null;

  // sheetUrl-Ableitung identisch zum regulären Pfad (webhooks.js).
  const sheetsCfg = kunde?.sheets_sync;
  const sheetUrl = (sheetsCfg?.enabled && sheetsCfg?.spreadsheet_id)
    ? `https://docs.google.com/spreadsheets/d/${sheetsCfg.spreadsheet_id}/edit`
    : (funnel?.extern_sheet_url || null);

  // Empfänger vorab ermitteln (fürs Log/Return) — gleiche Regel wie in sendBewerbungsMail.
  const recipients = bewerbungsEmpfaenger(job, kunde);

  const eingegangen = eingegangenAm ?? bew.created_at ?? null;
  // Anhänge baut sendBewerbungsMail selbst aus bewerbung.anhaenge als stabile
  // Portal-Token-Links (keine rohe Signed URL mehr in der Mail).
  const resend = await sendBewerbungsMail({
    kunde, job,
    bewerbung: { ...bew, quelle: bew.quelle || 'perspective' },
    sheetUrl,
    eingegangenAm: eingegangen,
  });

  return {
    recipients,
    resendId: resend?.id || null,
    skipped: recipients.length === 0,
    bewerbung: { id: bew.id, name: bew.name, email: bew.email },
    job: { id: job.id, stelle: job.stelle },
    kunde: { id: kunde?.id, firmenname: kunde?.firmenname },
  };
}

/* ───────────────────── Mail an Kunden senden ───────────────────── */

function escape(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function sendEntwurfsMail({ to, betreff, anschreiben, job, kunde, creatives, adcopies, funnelUrl, sheetUrl, reviewUrl, avvUrl, variant = 'entwurf', renderOnly = false, internBcc = true }) {
  // renderOnly = true → nur rendern (Vorschau), kein Versand, kein RESEND-Key nötig.
  if (!renderOnly && !process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY nicht gesetzt.');
  const istUpdate = variant === 'update';
  // Wortlaut je nach Variante — Entwurfs-Erstversand vs. Kampagnen-Update während der Live-Phase.
  const eyebrow = istUpdate ? 'Kampagnen-Update zur Freigabe' : 'Entwürfe zur Freigabe';
  const reviewHeadline = istUpdate ? 'Neue Anzeigen freigeben?' : 'Bereit für Feedback?';
  const reviewIntro = istUpdate
    ? t(kunde, 'Wir haben neue Werbeanzeigen erstellt, um die Performance weiter zu verbessern. Schau sie dir an und gib sie frei', 'Wir haben neue Werbeanzeigen erstellt, um die Performance weiter zu verbessern. Sehen Sie sie sich an und geben Sie sie frei')
    : t(kunde, 'Du kannst die Entwürfe direkt online kommentieren oder freigeben', 'Sie können die Entwürfe direkt online kommentieren oder freigeben');
  const reviewCta = istUpdate ? 'Ansehen &amp; freigeben →' : 'Entwürfe kommentieren &amp; freigeben →';
  const _tpl = await renderEmail(istUpdate ? 'kampagne_update' : 'entwurf_runde', kunde, { stelle: job?.stelle || '' });
  const betreffFallback = _tpl?.subject || (istUpdate
    ? t(kunde, 'Neue Werbeanzeigen für deine Kampagne 📬', 'Neue Werbeanzeigen für Ihre Kampagne 📬')
    : t(kunde, 'Deine Entwürfe sind fertig 🎨', 'Ihre Entwürfe sind fertig 🎨'));

  // Brand-Override wie in sendAnfrageMail: bei bekanntem mail_brand (z. B. 'nw_solar')
  // Bild-Logo im Kopf (max-height 48px) + Absender-Anzeigename. Ohne/unbekannt → wie bisher.
  const brandBasis = getBranding(kunde?.agentur);
  const mailBrand = String(kunde?.mail_brand || '').trim();
  const brandLogoUrl = MAIL_BRAND_LOGOS[mailBrand] || null;
  const absenderName = MAIL_BRAND_ABSENDER[mailBrand] || null;
  const brand = brandLogoUrl
    ? { ...brandBasis, logoHtml: `<img src="${brandLogoUrl}" alt="${escape(absenderName || brandBasis.name)}" style="max-height:48px;width:auto;display:block;background:#fff;border-radius:6px;padding:6px 10px;">` }
    : brandBasis;
  // Begrüßung zentral (eine Quelle): Grußzeile aus anrede(kunde), Anschreiben
  // ohne eigene Begrüßung (evtl. mitgelieferte wird entfernt).
  const gruss = anrede(kunde);
  const safeAnschreiben = escape(stripLeadingGreeting(anschreiben || '')).replace(/\n/g, '<br>');
  const firma = escape(kunde?.firmenname || '');
  const stelle = escape(job?.stelle || '');

  // Sortiere Creatives — Bilder zuerst (1:1 → 4:5 → 9:16), dann Videos
  const FORMAT_RANK = { quadrat: 0, feed: 1, story: 2 };
  const sortedCreatives = [...creatives].sort((a, b) => {
    if (a.typ !== b.typ) return a.typ === 'video' ? 1 : -1;
    if (a.format !== b.format) return (FORMAT_RANK[a.format] ?? 9) - (FORMAT_RANK[b.format] ?? 9);
    return 0;
  });

  const istNeukunden = job?.projekttyp === 'neukundengewinnung';
  // Manuelle Neukunden-Copies: ueberschriften[0] = Headline, [1] = Beschreibung.
  const hl = a => (Array.isArray(a?.ueberschriften) ? a.ueberschriften[0] : '') || '';
  const bs = a => (Array.isArray(a?.ueberschriften) ? a.ueberschriften[1] : '') || '';
  // Medien-Kachel (Bild/Video) für ein Creative.
  const mediaHtml = c => {
    const badge = c.typ === 'video' ? 'Reel' : (c.format === 'story' ? '9:16 Story' : c.format === 'feed' ? '4:5 Feed' : '1:1 Feed');
    // Vermerk bei generischen KI-Personen (Creative-Wizard V2) — nur bei gesetztem Flag,
    // bestehende Creatives (false) bleiben unverändert.
    const kiVermerk = c.enthaelt_ki_personen
      ? `<div style="font-size:11px;color:#8a5a00;background:#fff7e6;padding:5px 10px;border-top:1px solid #ffe0a3;">🤖 Hinweis: enthält generische KI-Personen (keine real abgebildeten Personen).</div>`
      : (c.quelle === 'higgsfield_video'
        ? `<div style="font-size:11px;color:#8a5a00;background:#fff7e6;padding:5px 10px;border-top:1px solid #ffe0a3;">🤖 Hinweis: enthält KI-bearbeitetes Bildmaterial (animiert).</div>`
        : '');
    if (c.typ === 'video') {
      // Poster (erstes Frame) liegt bei animierten Clips in bild_ohne_logo_url. <video> spielt
      // in Mail-Clients unzuverlässig → Poster mit ▶, verlinkt auf den Clip.
      const poster = c.bild_ohne_logo_url || null;
      const inner = poster
        ? `<span style="position:relative;display:inline-block;"><img src="${poster}" alt="" width="500" style="max-width:100%;display:block;"/><span style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font-size:44px;color:#fff;text-shadow:0 2px 8px rgba(0,0,0,.6);">▶</span></span><span style="display:block;font-size:11px;color:#5a5955;padding:8px;text-align:center;">▶ ${badge} · Clip ansehen</span>`
        : `<div style="padding:16px;text-align:center;"><strong>▶ ${badge}</strong><br><span style="font-size:11px;color:#5a5955;">Video ansehen</span></div>`;
      return `<a href="${c.bild_url}" target="_blank" style="display:block;text-decoration:none;color:#0a0a0a;background:#fafaf8;border-bottom:1px solid #ececea;">${inner}</a>${kiVermerk}`;
    }
    return `<img src="${c.bild_url}" alt="" width="500" style="max-width:100%;display:block;"/>${kiVermerk}`;
  };
  // Copy-Block wie bei Meta: Primary Text, darunter Headline + Beschreibung.
  const copyHtml = a => `
    ${a.text ? `<div style="font-size:13px;line-height:1.55;color:#2a2a2a;white-space:pre-wrap;margin:0 0 10px;">${escape(a.text)}</div>` : ''}
    ${hl(a) ? `<div style="font-size:15px;font-weight:700;color:#0a0a0a;margin:0 0 3px;">${escape(hl(a))}</div>` : ''}
    ${bs(a) ? `<div style="font-size:12px;color:#5a5955;">${escape(bs(a))}</div>` : ''}`;

  let creativesHtml, adcopiesHtml;
  if (istNeukunden) {
    // Neukundengewinnung: Creative + zugeordnete Copy als PAAR (wie die Anzeige bei Meta),
    // darunter nicht zugeordnete Copies als „Allgemeine Textvarianten".
    const copyById = Object.fromEntries((adcopies || []).map(a => [a.id, a]));
    const zugeordnet = new Set(sortedCreatives.map(c => c.adcopy_id).filter(Boolean));
    creativesHtml = sortedCreatives.length === 0 ? '' : `
<h2 style="font-size:16px;font-weight:700;color:#0a0a0a;margin:32px 0 14px;">Anzeigen</h2>
${sortedCreatives.map(c => {
  const copy = c.adcopy_id ? copyById[c.adcopy_id] : null;
  return `<div style="margin:0 0 22px;border:1px solid #ececea;border-radius:10px;overflow:hidden;">
    ${mediaHtml(c)}
    ${copy ? `<div style="padding:14px 16px;">${copyHtml(copy)}</div>` : ''}
  </div>`;
}).join('')}`;
    const allgemein = (adcopies || []).filter(a => !zugeordnet.has(a.id));
    adcopiesHtml = allgemein.length === 0 ? '' : `
<h2 style="font-size:16px;font-weight:700;color:#0a0a0a;margin:32px 0 14px;">Allgemeine Textvarianten</h2>
${allgemein.map(a => `
<div style="margin:0 0 18px;padding:16px;background:#fafaf8;border:1px solid #ececea;border-radius:8px;">
  ${a.stil ? `<div style="font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#5a5955;margin-bottom:8px;">${escape(a.stil)}</div>` : ''}
  ${copyHtml(a)}
</div>`).join('')}`;
  } else {
    // Recruiting: unverändert — Creatives-Liste + Werbetexte nach festen Stilen.
    creativesHtml = sortedCreatives.length === 0 ? '' : `
<h2 style="font-size:16px;font-weight:700;color:#0a0a0a;margin:32px 0 14px;">Creatives</h2>
<table width="100%" cellpadding="0" cellspacing="0">
  ${sortedCreatives.map(c => {
    const badge = c.typ === 'video' ? 'Reel' : (c.format === 'story' ? '9:16 Story' : c.format === 'feed' ? '4:5 Feed' : '1:1 Feed');
    if (c.typ === 'video') {
      return `<tr><td style="padding:8px 0;"><a href="${c.bild_url}" target="_blank" style="display:block;text-decoration:none;color:#0a0a0a;background:#fafaf8;border:1px solid #ececea;border-radius:8px;padding:16px;text-align:center;"><strong>▶ ${badge}</strong><br><span style="font-size:11px;color:#5a5955;">Video ansehen</span></a></td></tr>`;
    }
    return `<tr><td style="padding:8px 0;"><div style="position:relative;"><img src="${c.bild_url}" alt="" width="500" style="max-width:100%;display:block;border-radius:8px;border:1px solid #ececea;"/><div style="font-size:11px;color:#9a9994;padding-top:6px;">${badge}</div></div></td></tr>`;
  }).join('')}
</table>`;

    const styleLabels = {
      emotional: 'Emotional / Story',
      benefit:   'Benefit-fokussiert',
      kompakt:   'Knackig / Hook',
    };
    const sortedAdcopies = ['emotional', 'benefit', 'kompakt']
      .map(s => adcopies.find(a => a.stil === s))
      .filter(Boolean);

    adcopiesHtml = sortedAdcopies.length === 0 ? '' : `
<h2 style="font-size:16px;font-weight:700;color:#0a0a0a;margin:32px 0 14px;">Werbetexte</h2>
${sortedAdcopies.map(a => `
<div style="margin:0 0 18px;padding:16px;background:#fafaf8;border:1px solid #ececea;border-radius:8px;">
  <div style="font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#5a5955;margin-bottom:8px;">${escape(styleLabels[a.stil] || a.stil)}</div>
  <div style="font-size:13px;line-height:1.55;color:#2a2a2a;white-space:pre-wrap;">${escape(a.text || '')}</div>
</div>
`).join('')}`;
  }

  const funnelHtml = funnelUrl ? `
<h2 style="font-size:16px;font-weight:700;color:#0a0a0a;margin:32px 0 14px;">Bewerbungs-Funnel</h2>
<table width="100%" cellpadding="0" cellspacing="0">
  <tr><td align="center" style="padding:8px 0;">
    <a href="${escape(funnelUrl)}" style="display:inline-block;background:${brand.accent};color:${brand.accentInk};text-decoration:none;font-weight:700;font-size:14px;padding:14px 28px;border-radius:100px;">→ Funnel-Vorschau ansehen</a>
    <div style="font-size:11px;color:#9a9994;margin-top:8px;">${escape(funnelUrl)}</div>
  </td></tr>
</table>` : '';

  const sheetHtml = sheetUrl ? `
<table width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px;">
  <tr><td align="center" style="padding:8px 0;">
    <a href="${escape(sheetUrl)}" style="display:inline-block;background:#fafaf8;color:#0a0a0a;text-decoration:none;font-weight:600;font-size:13px;padding:10px 22px;border-radius:100px;border:1px solid #ececea;">📊 Google Sheet öffnen</a>
  </td></tr>
</table>` : '';

  const reviewHtml = reviewUrl ? `
<div style="margin:32px 0 8px;padding:24px;background:${brand.accent}1a;border:1px solid #ececea;border-radius:14px;text-align:center;">
  <h2 style="font-size:17px;font-weight:700;color:${brand.primary};margin:0 0 6px;">${reviewHeadline}</h2>
  <p style="font-size:13px;color:#5a5955;margin:0 0 16px;line-height:1.55;">${reviewIntro} — alles in einer Übersicht.</p>
  <a href="${escape(reviewUrl)}" style="display:inline-block;background:${brand.accent};color:${brand.accentInk};text-decoration:none;font-weight:700;font-size:15px;padding:14px 32px;border-radius:100px;">${reviewCta}</a>
</div>` : '';

  // Landingpage-Link (nur Neukundengewinnung + job.url gesetzt): OBERHALB der Anzeigen-Paare,
  // damit der Kunde zuerst die Zielseite ansieht und dann die Anzeigen freigibt.
  const landingUrl = (istNeukunden && job?.url) ? String(job.url).trim() : '';
  const landingpageHtml = landingUrl ? `
<div style="margin:28px 0 4px;padding:16px 18px;background:#fafaf8;border:1px solid #ececea;border-radius:10px;">
  <div style="font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#5a5955;margin-bottom:8px;">Landingpage</div>
  <p style="font-size:13px;color:#5a5955;margin:0 0 12px;line-height:1.5;">${t(kunde, 'Das ist die Seite, auf der eure Anzeigen landen — schau sie dir zuerst an', 'Das ist die Seite, auf der Ihre Anzeigen landen — sehen Sie sie sich zuerst an')}:</p>
  <a href="${escape(landingUrl)}" style="display:inline-block;background:${brand.accent};color:${brand.accentInk};text-decoration:none;font-weight:700;font-size:14px;padding:12px 24px;border-radius:100px;">→ Zur Landingpage</a>
  <div style="font-size:11px;color:#9a9994;margin-top:8px;word-break:break-all;">${escape(landingUrl)}</div>
</div>` : '';

  const html = `<!doctype html>
<html lang="de"><body style="margin:0;padding:0;background:#f0efed;font-family:-apple-system,'Helvetica Neue',Helvetica,Arial,sans-serif;color:#0a0a0a;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f0efed;padding:32px 0;"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:16px;overflow:hidden;max-width:600px;width:100%;">
  <tr><td style="background:${brand.primary};padding:22px 32px;">
    ${brand.logoHtml}
    ${kunde?.logo_url ? `<img src="${escape(kunde.logo_url)}" alt="${firma}" style="height:36px;float:right;background:#fff;border-radius:6px;padding:4px;">` : ''}
  </td></tr>
  <tr><td style="padding:28px 32px 8px;">
    <h1 style="font-size:22px;font-weight:700;letter-spacing:-0.02em;margin:0 0 6px;color:#0a0a0a;">${stelle}${stelle && firma ? ' · ' : ''}${firma}</h1>
    <p style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#9a9994;margin:0 0 22px;">${eyebrow}</p>
    <p style="font-size:15px;line-height:1.55;color:#0a0a0a;margin:0 0 14px;">${escape(gruss)},</p>
    <p style="font-size:14px;line-height:1.6;color:#2a2a2a;margin:0 0 8px;">${safeAnschreiben}</p>
  </td></tr>
  <tr><td style="padding:0 32px 24px;">
    ${reviewHtml}
    ${landingpageHtml}
    ${creativesHtml}
    ${adcopiesHtml}
    ${funnelHtml}
    ${sheetHtml}
    ${avvUrl ? `
    <p style="margin:18px 0 0;font-size:12px;line-height:1.6;color:#5a5955;">📄 Nebenbei: Der Auftragsverarbeitungsvertrag ist noch offen — ${t(kunde, 'du kannst ihn direkt auf der Freigabe-Seite oder', 'Sie können ihn direkt auf der Freigabe-Seite oder')} <a href="${escape(avvUrl)}" style="color:${brand.primary};font-weight:600;">hier ansehen &amp; akzeptieren</a>.</p>` : ''}
  </td></tr>
  <tr><td style="padding:20px 32px;background:#fafaf8;border-top:1px solid #ececea;">
    <p style="font-size:13px;line-height:1.6;color:#5a5955;margin:0;">${t(kunde, 'Bei Änderungswünschen kannst du direkt im', 'Bei Änderungswünschen können Sie direkt im')} <a href="${escape(reviewUrl || '#')}" style="color:${brand.primary};">Review-Tool</a> ${t(kunde, 'kommentieren oder einfach auf diese Mail antworten.', 'kommentieren oder einfach auf diese Mail antworten.')}</p>
  </td></tr>
  <tr><td style="padding:14px 32px;background:#fafaf8;text-align:center;">
    <p style="font-size:11px;color:#9a9994;margin:0;">${escape(brand.footer)} · <a href="${brand.websiteUrl}" style="color:#5a5955;text-decoration:none;border-bottom:1px dotted #c0bfba;">${escape(brand.websiteUrl.replace(/^https?:\/\//, ''))}</a></p>
  </td></tr>
</table></td></tr></table></body></html>`;

  const textParts = [`${gruss},\n\n${stripLeadingGreeting(anschreiben || '')}`];
  if (reviewUrl) textParts.push(`\n→ ${istUpdate ? 'Neue Anzeigen ansehen & freigeben' : 'Entwürfe kommentieren & freigeben'}: ${reviewUrl}`);
  if (landingUrl) textParts.push(`\nZur Landingpage: ${landingUrl}`);
  if (sortedCreatives.length) textParts.push(`\n${sortedCreatives.length} Creative(s) im Anhang/eingebettet.`);
  const textStyleLabels = { emotional: 'Emotional / Story', benefit: 'Benefit-fokussiert', kompakt: 'Knackig / Hook' };
  const textAdcopies = istNeukunden
    ? (adcopies || [])
    : ['emotional', 'benefit', 'kompakt'].map(s => (adcopies || []).find(a => a.stil === s)).filter(Boolean);
  if (textAdcopies.length) {
    textParts.push(istNeukunden ? '\nTexte:' : '\nWerbetexte:');
    for (const a of textAdcopies) {
      const label = istNeukunden ? (a.stil || 'Copy') : (textStyleLabels[a.stil] || a.stil);
      const zusatz = istNeukunden
        ? [hl(a) && `Headline: ${hl(a)}`, bs(a) && `Beschreibung: ${bs(a)}`].filter(Boolean).join('\n')
        : '';
      textParts.push(`\n— ${label} —\n${a.text || ''}${zusatz ? '\n' + zusatz : ''}\n`);
    }
  }
  if (funnelUrl) textParts.push(`\nFunnel-Vorschau: ${funnelUrl}`);
  if (sheetUrl) textParts.push(`Google Sheet: ${sheetUrl}`);
  if (avvUrl) textParts.push(`\n📄 Bitte noch bestätigen — AVV ansehen & akzeptieren: ${avvUrl}`);

  const fromFinal = absenderName ? mitAbsendername(getMailFrom(brandBasis), absenderName) : getMailFrom(brand);
  if (renderOnly) {
    // Vorschau: exakt derselbe gerenderte Stand wie beim echten Versand — nur ohne Fetch.
    return { subject: betreff || betreffFallback, html, text: textParts.join('\n'), from: fromFinal };
  }

  const response = await fetch(RESEND_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    body: JSON.stringify({
      // Absender-ADRESSE unverändert (Agentur/verifiziert); nur der Anzeigename wird bei
      // bekanntem mail_brand ersetzt — identisch zu sendAnfrageMail.
      from: fromFinal,
      to,
      bcc: internBcc ? getInternalBcc([], Array.isArray(to) ? to : [to]) : [],
      reply_to: getMailReplyTo(brand),
      subject: betreff || betreffFallback,
      html,
      text: textParts.join('\n'),
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Resend ${response.status}: ${body.slice(0, 300)}`);
  }
  return await response.json();
}

import express from 'express';
import cors from 'cors';
import { requireAuth, requireAdmin } from './auth.js';
import { isAdminEmail } from './team.js';
import { resolveFlags, listFlags, setFlag } from './feature-flags.js';
import kundenRouter from './routes/kunden.js';
import sucheRouter from './routes/suche.js';
import jobsRouter from './routes/jobs.js';
import creativesRouter from './routes/creatives.js';
import adcopiesRouter from './routes/adcopies.js';
import reelRouter from './routes/reel.js';
import funnelsRouter from './routes/funnels.js';
import perspectiveRouter from './routes/perspective.js';
import exportsRouter from './routes/exports.js';
import publicRouter from './routes/public.js';
import webhooksRouter from './routes/webhooks.js';
import anhaengeRouter from './routes/anhaenge.js';
import bewerbungenRouter from './routes/bewerbungen.js';
import gesellenwerkRouter from './routes/gesellenwerk.js';
import zahlungenRouter from './routes/zahlungen.js';
import zahlungenWebhookRouter from './routes/zahlungen-webhook.js';
import eigeneLeadsRouter from './routes/eigene-leads.js';
import projekteRouter from './routes/projekte.js';
import analyseFunnelRouter from './routes/analyse-funnel.js';
import offerCatalogRouter from './routes/offer-catalog.js';
import easybillCustomersRouter from './routes/easybill-customers.js';
import offersRouter from './routes/offers.js';
import invoicesRouter from './routes/invoices.js';
import hiresRouter from './routes/hires.js';
import controllingRouter from './routes/controlling.js';
import metaRouter from './routes/meta.js';
import bestandskundenRouter from './routes/bestandskunden.js';
import heuteRouter from './routes/heute.js';
import gmailRouter from './routes/gmail.js';
import controllingOpsRouter from './routes/controlling-ops.js';
import brandAssetsRouter from './routes/brand-assets.js';
import anfragenRouter from './routes/anfragen.js';
import stilvorlagenRouter from './routes/stilvorlagen.js';
import emailVorlagenRouter from './routes/email-vorlagen.js';
import assistentRouter from './routes/assistent.js';
import vorqualStandardfelderRouter from './routes/vorqual-standardfelder.js';
import vorqualZuordnungRouter from './routes/vorqual-zuordnung.js';
import pixelRouter from './routes/pixel.js';
import { ensureBucket } from './storage.js';
import { supabase } from './supabase.js';
import easybillWebhookRouter from './routes/easybill-webhook.js';
import { startEasybillCustomerSyncScheduler } from './easybill-sync.js';
import { startOfferSyncScheduler } from './offer-sync.js';
import { startInvoiceSyncScheduler } from './invoice-sync.js';
import { startBillingScheduler } from './billing-scheduler.js';
import { startReminderScheduler } from './billing-reminder.js';
import { startLiveTerminReminderScheduler } from './live-termin-reminder.js';
import { startWeeklyCloseSummaryScheduler } from './weekly-close-summary.js';
import { startEntwurfsReminderScheduler } from './entwurfs-reminder.js';
import { startLiegenbleiberScheduler } from './liegenbleiber.js';
import { startDailyBewerbungsReportScheduler } from './daily-bewerbungs-report.js';
import { startWeeklyBewerbungsReportScheduler } from './weekly-bewerbungs-report.js';
import { startEigeneLeadsScheduler } from './eigene-leads-scheduler.js';
import { startCampaignReminderScheduler } from './campaign-reminder.js';
import { startMetaSyncScheduler } from './meta-sync.js';
import { startWeeklyFeedbackScheduler } from './weekly-feedback.js';
import { startUploadBenachrichtigungScheduler } from './upload-benachrichtigung.js';
import { startBestandskundenScheduler } from './bestandskunden-sync.js';
import { startQontoScheduler } from './qonto.js';
import { startSslWatchdogScheduler } from './ssl-watchdog.js';
import { nimmOffeneLaeufeAuf } from './laeufe.js';
import laeufeRouter from './routes/laeufe.js';

const app = express();
const PORT = process.env.PORT || 3001;

const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'https://inside.talent-one.de,https://recruiting.nowagwirth.com,http://localhost:5173')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

const globalCors = cors({
  origin(origin, cb) {
    if (!origin) return cb(null, true);
    if (allowedOrigins.includes(origin)) return cb(null, true);
    cb(new Error(`Origin nicht erlaubt: ${origin}`));
  },
  credentials: true,
});
// Globales CORS NICHT auf die öffentlichen Webhook-Ingest-Routen anwenden — die
// müssen Browser-Posts von beliebigen (selbst gehosteten) Landingpages annehmen und
// setzen ihr eigenes permissives CORS im webhooksRouter. Sonst blockt die
// Allow-List hier fremde Origins mit „Origin nicht erlaubt" (500).
app.use((req, res, next) => {
  if (req.path.startsWith('/api/webhooks')) return next();
  return globalCors(req, res, next);
});
// easybill-Webhook MUSS vor express.json() gemountet werden — der Handler
// braucht den Raw-Body für die HMAC-Signatur-Verifikation.
app.use('/api/webhooks/easybill', easybillWebhookRouter);

app.use(express.json({ limit: '35mb' })); // PDFs + Bild-Creatives als base64 (Bild bis 25 MB → ~34 MB base64). Videos laufen NICHT hierüber (Direct-Upload in den Bucket).

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'TalentOne Inside Backend' });
});

// Public — KEIN Login (Kunde lädt Logo/Fotos via Token-Link hoch).
app.use('/api/public', publicRouter);
app.use('/api/webhooks', webhooksRouter);
// Stabiler Anhang-Download — eigene Dual-Auth (intern Bearer / Portal-Token),
// daher bewusst VOR den requireAuth-Routern und ohne globales requireAuth.
app.use('/api/anhaenge', anhaengeRouter);
// Gmail (Phase 2): OAuth-Callback ist public, übrige Routen self-guarden Admin.
app.use('/api/gmail', gmailRouter);

// Geschützt — nur eingeloggte Mitarbeiter.
app.use('/api/kunden', requireAuth, kundenRouter);
app.use('/api/jobs', requireAuth, jobsRouter);
app.use('/api/creatives', requireAuth, creativesRouter);
app.use('/api/laeufe', requireAuth, laeufeRouter);
app.use('/api/adcopies', requireAuth, adcopiesRouter);
app.use('/api/reel', requireAuth, reelRouter);
app.use('/api/funnels', requireAuth, funnelsRouter);
app.use('/api/perspective', requireAuth, perspectiveRouter);
app.use('/api/bewerbungen', requireAuth, bewerbungenRouter);
app.use('/api/gesellenwerk', requireAuth, gesellenwerkRouter);
// PayPal Webhook — KEIN Auth (PayPal ruft direkt auf, Signatur-Verifikation im Handler).
// Muss VOR dem auth-geschützten zahlungenRouter mit gleicher Basis-URL gemountet werden.
app.use('/api/zahlungen/webhook', zahlungenWebhookRouter);
app.use('/api/zahlungen', requireAuth, zahlungenRouter);
app.use('/api/projekte', requireAuth, projekteRouter);
app.use('/api/suche', requireAuth, sucheRouter);
app.use('/api/analyse-funnel', requireAuth, analyseFunnelRouter);
app.use('/api/offer-catalog', requireAuth, offerCatalogRouter);
app.use('/api/offer-catalog/brand-assets', requireAuth, brandAssetsRouter);
app.use('/api/easybill-customers', requireAuth, easybillCustomersRouter);
app.use('/api/offers', requireAuth, offersRouter);
app.use('/api/invoices', requireAuth, invoicesRouter);
app.use('/api/hires', requireAuth, hiresRouter);
app.use('/api/controlling', requireAuth, controllingRouter);
app.use('/api/meta', requireAuth, requireAdmin, metaRouter);
app.use('/api/pixel', requireAuth, requireAdmin, pixelRouter);
app.use('/api/bestandskunden', requireAuth, requireAdmin, bestandskundenRouter);
app.use('/api/heute', requireAuth, requireAdmin, heuteRouter);
app.use('/api/controlling-ops', requireAuth, controllingOpsRouter);
app.use('/api/anfragen', requireAuth, anfragenRouter);
app.use('/api/stilvorlagen', requireAuth, stilvorlagenRouter);
app.use('/api/email-vorlagen', requireAuth, emailVorlagenRouter);
app.use('/api/assistent', requireAuth, assistentRouter);
app.use('/api/eigene-leads', requireAuth, eigeneLeadsRouter);
app.use('/api/vorqual-standardfelder', requireAuth, vorqualStandardfelderRouter);
app.use('/api/vorqual-zuordnung', requireAuth, vorqualZuordnungRouter);
app.use('/api', requireAuth, exportsRouter); // mountet /api/jobs/:id/export/...

// Wer bin ich? Wird vom Frontend genutzt, um Admin-only-Menüs auszublenden.
app.get('/api/me', requireAuth, async (req, res) => {
  const email = req.user?.email || null;
  let flags = {};
  try { flags = await resolveFlags(email); } catch (e) { console.warn('[me] flags:', e.message); }
  res.json({
    email,
    is_admin: !!(email && isAdminEmail(email)),
    flags,
  });
});

// Alte Public-Links (Portal/Bewerbungen) für eingeloggte Inside-Nutzer auflösen:
// Token → interne IDs, damit das Frontend auf die interne Stelle umleiten kann.
// bewerbungen_token → Stelle (+ Kunde); portal_token → Kunde; ?bewerbung → deren
// Stelle (liefert/überschreibt job_id, nur wenn sie zum aufgelösten Kunden gehört
// — kein Fremd-Leak). requireAuth: nur für eingeloggte Inside-Nutzer.
app.get('/api/resolve-public-token/:token', requireAuth, async (req, res) => {
  const token = req.params.token;
  const bewId = req.query.bewerbung || null;
  if (!token) return res.status(400).json({ error: 'Token fehlt.' });
  try {
    let kunde_id = null, job_id = null, bewerbung_id = null;

    // 1) bewerbungen_token → Stelle (+ Kunde)
    const { data: job } = await supabase.from('talentone_jobs')
      .select('id, kunde_id').eq('bewerbungen_token', token).maybeSingle();
    if (job) { job_id = job.id; kunde_id = job.kunde_id; }

    // 2) sonst portal_token → Kunde
    if (!kunde_id) {
      const { data: kunde } = await supabase.from('talentone_kunden')
        .select('id').eq('portal_token', token).maybeSingle();
      if (kunde) kunde_id = kunde.id;
    }

    // 3) ?bewerbung → deren Stelle (liefert job_id v.a. im Portal-Fall)
    if (bewId) {
      const { data: bew } = await supabase.from('talentone_bewerbungen')
        .select('id, job_id').eq('id', bewId).maybeSingle();
      if (bew?.job_id) {
        const { data: bjob } = await supabase.from('talentone_jobs')
          .select('id, kunde_id').eq('id', bew.job_id).maybeSingle();
        if (bjob && (!kunde_id || bjob.kunde_id === kunde_id)) {
          job_id = bjob.id; kunde_id = bjob.kunde_id; bewerbung_id = bew.id;
        }
      }
    }

    if (!kunde_id) return res.status(404).json({ error: 'Token nicht gefunden.' });
    res.json({ kunde_id, job_id, bewerbung_id });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Feature-Flags verwalten (Admin). GET Liste, PUT { flag, email?, enabled }.
app.get('/api/flags', requireAuth, requireAdmin, async (req, res) => {
  try { res.json({ flags: await listFlags() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/flags', requireAuth, requireAdmin, async (req, res) => {
  const { flag, email, enabled } = req.body || {};
  try { await setFlag({ flag, email: email || null, enabled, updatedBy: req.user?.email || null }); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

app.use((err, req, res, _next) => {
  console.error('[Inside] Fehler:', err.message);
  res.status(500).json({ error: err.message || 'Interner Fehler' });
});

app.listen(PORT, () => {
  console.log(`✅ TalentOne Inside Backend läuft auf Port ${PORT}`);
  startEasybillCustomerSyncScheduler();
  startOfferSyncScheduler();
  startInvoiceSyncScheduler();
  startBillingScheduler();
  startReminderScheduler();
  startLiveTerminReminderScheduler();
  startWeeklyCloseSummaryScheduler();
  startEntwurfsReminderScheduler();
  startLiegenbleiberScheduler();
  startDailyBewerbungsReportScheduler();
  startWeeklyBewerbungsReportScheduler();
  startEigeneLeadsScheduler();
  startCampaignReminderScheduler();
  startMetaSyncScheduler();
  startWeeklyFeedbackScheduler();
  startUploadBenachrichtigungScheduler();
  startBestandskundenScheduler();
  startQontoScheduler();
  startSslWatchdogScheduler();
  // Hintergrund-Läufe (Übersetzung/Creatives), die ein Deploy/Neustart unterbrochen hat,
  // wieder aufnehmen — kurz verzögert, damit der Server erst sauber steht.
  setTimeout(() => nimmOffeneLaeufeAuf().catch(err => console.error('[laeufe] wiederaufnahme:', err.message)), 15_000);
  ensureBucket('brand-assets', { isPublic: false }).catch(err => console.warn('[storage] bucket create:', err.message));
  // Creatives-Bucket: 200 MB (Video-Reels via Direct-Upload) + erlaubte MIME-Typen (inkl. .mov).
  ensureBucket('talentone-creatives', {
    isPublic: true,
    fileSizeLimit: 209715200, // 200 MB
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/quicktime'],
  }).catch(err => console.warn('[storage] creatives bucket:', err.message));
});

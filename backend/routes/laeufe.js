// GET /api/laeufe?job_id=&stunden=24 — laufende + kürzlich beendete Hintergrund-Läufe
// (Übersetzung, Creative-Generierung) für Badges in Stellen-Kopf, Topbar und Heute.
import { Router } from 'express';
import { ladeLaeufe, brichLaufAb } from '../laeufe.js';

const router = Router();

router.get('/', async (req, res) => {
  try {
    const stunden = Math.min(Math.max(parseInt(req.query.stunden, 10) || 24, 1), 168);
    const laeufe = await ladeLaeufe({ job_id: req.query.job_id || null, seitStunden: stunden });
    res.json({ laeufe });
  } catch (err) {
    console.error('[laeufe]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/laeufe/:id/abbrechen — Lauf bewusst stoppen (wird nicht wieder aufgenommen).
router.post('/:id/abbrechen', async (req, res) => {
  try {
    const r = await brichLaufAb(req.params.id, { von: req.user?.email || null });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json({ ok: true, lauf: { id: r.lauf.id, status: r.lauf.status, fertig: r.lauf.fertig, gesamt: r.lauf.gesamt } });
  } catch (err) {
    console.error('[laeufe/abbrechen]', err.message);
    res.status(500).json({ error: err.message });
  }
});

export default router;

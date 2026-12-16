// Serverseitige Hintergrund-Entfernung (Personen-Freisteller) für Layout-Vorlagen
// und „Eigene Anzeige → Kundenfoto verbessert“.
//
// Primär: rembg (Open Source) lokal im Backend-Container, kein Key, keine Kosten.
//   Python-Runner backend/rembg/freistellen.py, Modell im Image gecacht (U2NET_HOME).
//   Es entsteht nur eine Maske; die Bildpixel (Gesichter) bleiben unverändert.
// Rein lokal: kein externer Dienst, kein Fallback. Fotos verlassen den Server nicht.
// remove.bg ist seit 01.12.2026 abgeschaltet und entfällt.
//
// Ergebnisse werden pro Referenzbild in talentone_freisteller gecacht.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { supabase } from './supabase.js';
import { uploadBuffer, fetchAsBuffer } from './storage.js';
import { STORAGE_BUCKET } from './imagegen.js';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'rembg', 'freistellen.py');
export const REMBG_MODELL = process.env.REMBG_MODEL || 'isnet-general-use';
const REMBG_TIMEOUT_MS = 180_000;

function rembgVerfuegbar() {
  return existsSync(RUNNER) && !!process.env.U2NET_HOME;
}

export function freistellerVerfuegbar() {
  return rembgVerfuegbar();
}

// Ein Lauf zur Zeit: der VPS hat 1 CPU / 3 GB, das Modell braucht ~0,5–1 GB.
let kette = Promise.resolve();
function seriell(fn) {
  const p = kette.then(fn, fn);
  kette = p.catch(() => {});
  return p;
}

export function rembgFreistellen(imageBuffer, modell = REMBG_MODELL) {
  return seriell(() => new Promise((resolve) => {
    const proc = spawn('python3', [RUNNER, modell], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; let err = '';
    const timer = setTimeout(() => { proc.kill('SIGKILL'); }, REMBG_TIMEOUT_MS);
    proc.stdout.on('data', d => out.push(d));
    proc.stderr.on('data', d => { err += d.toString(); });
    proc.on('error', e => { clearTimeout(timer); resolve({ ok: false, reason: `rembg: ${e.message}` }); });
    proc.on('close', code => {
      clearTimeout(timer);
      const buf = Buffer.concat(out);
      if (code === 0 && buf.length > 100) resolve({ ok: true, buffer: buf, quelle: 'rembg' });
      else resolve({ ok: false, reason: `rembg exit ${code}: ${err.trim().split('\n').pop()?.slice(0, 180) || 'kein Ergebnis'}` });
    });
    proc.stdin.on('error', () => {});
    proc.stdin.end(imageBuffer);
  }));
}

// Rohe Hintergrund-Entfernung. Gibt { ok, buffer, quelle } oder { ok:false, reason }.
export async function removePersonBackground(imageBuffer) {
  if (!rembgVerfuegbar()) return { ok: false, reason: 'kein_freisteller' };
  return rembgFreistellen(imageBuffer);
}

/**
 * Get-or-create: liefert den Freisteller (transparentes PNG) für ein
 * Referenzbild — aus dem Cache, sonst frisch erzeugt und gecacht.
 *
 * @returns {Promise<{ ok:boolean, cutoutUrl?:string, buffer?:Buffer, reason?:string }>}
 */
export async function getOrCreateFreisteller(referenzbild) {
  const refId = referenzbild?.id;
  const bildUrl = referenzbild?.bild_url;
  if (!refId || !bildUrl) return { ok: false, reason: 'kein Referenzbild' };

  const { data: cached } = await supabase.from('talentone_freisteller')
    .select('*').eq('referenzbild_id', refId).maybeSingle();
  if (cached?.ok && cached.cutout_url) {
    try {
      const { buffer } = await fetchAsBuffer(cached.cutout_url);
      return { ok: true, cutoutUrl: cached.cutout_url, buffer };
    } catch { /* Cache-URL kaputt → neu erzeugen */ }
  }
  if (!rembgVerfuegbar()) return { ok: false, reason: 'kein_freisteller' };
  // Fehlversuche (z. B. alte remove.bg-'no_key'-Zeilen) werden neu versucht.

  const { buffer: original } = await fetchAsBuffer(bildUrl);
  const res = await removePersonBackground(original);

  if (!res.ok) {
    await supabase.from('talentone_freisteller')
      .upsert({ referenzbild_id: refId, ok: false, reason: res.reason, cutout_url: null });
    return { ok: false, reason: res.reason };
  }

  const pfad = `freisteller/${referenzbild.kunde_id || 'k'}/${refId}.png`;
  const cutoutUrl = await uploadBuffer({
    bucket: STORAGE_BUCKET, path: pfad, buffer: res.buffer, contentType: 'image/png',
  });
  await supabase.from('talentone_freisteller')
    .upsert({ referenzbild_id: refId, ok: true, cutout_url: cutoutUrl, reason: null });
  return { ok: true, cutoutUrl, buffer: res.buffer };
}

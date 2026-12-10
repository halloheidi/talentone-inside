// Gemeinsamer Empfänger-Resolver für Bewerbungs-Mails an Kunden.
//
// Eine Regel für alle Eingangswege (Perspective-Webhook mit ?job_id oder
// ?kunde_id, Onepage, eigenes Formular, Nachversand):
//   1. talentone_jobs.bewerbung_email (pro Stelle, mehrere mit ; oder ,)
//   2. sonst talentone_kunden.email
// Ungültige Einträge fallen raus, Dubletten (Groß/Klein egal) werden entfernt.
//
// Hintergrund (Bruch, 12/2026): Der Multi-Stellen-Pfad (?kunde_id) lud die
// Stelle nur mit wenigen Spalten. bewerbung_email fehlte im Objekt, und die
// Mail ging still nur an die Kunden-Hauptadresse. ladeVollstaendigenJob()
// schließt das für jeden Aufrufer.

import { supabase } from './supabase.js';

const MAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseEmpfaenger(raw) {
  const seen = new Set();
  const out = [];
  for (const teil of String(raw || '').split(/[;,]/)) {
    const addr = teil.trim();
    if (!MAIL_RE.test(addr)) continue;
    const key = addr.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(addr);
  }
  return out;
}

export function bewerbungsEmpfaenger(job, kunde) {
  const proStelle = parseEmpfaenger(job?.bewerbung_email);
  if (proStelle.length) return proStelle;
  return parseEmpfaenger(kunde?.email);
}

/* Liefert die Stelle mit allen Spalten. Reduzierte Objekte (ohne
   bewerbung_email) werden nachgeladen; vollständige unverändert zurückgegeben. */
export async function ladeVollstaendigenJob(job) {
  if (!job?.id || Object.prototype.hasOwnProperty.call(job, 'bewerbung_email')) return job;
  const { data, error } = await supabase.from('talentone_jobs').select('*').eq('id', job.id).maybeSingle();
  if (error || !data) {
    console.warn(`[bewerbungs-empfaenger] Stelle ${job.id} nicht nachladbar: ${error?.message || 'nicht gefunden'}`);
    return job;
  }
  return { ...job, ...data };
}

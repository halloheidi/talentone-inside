// Hintergrund-Läufe (Übersetzung, Creative-Generierung) — DB-gestützt (Migration 128).
//
// Problem vorher: Läufe lagen nur in einer Map im Speicher. Ein Deploy / Container-
// Neustart brach sie still ab, ohne Spur und ohne Ergebnis (Hofhelferpaar 04.12.).
//
// Jetzt: eine Zeile je Lauf in talentone_laeufe (status laeuft → fertig/fehler/
// abgebrochen, gesamt/fertig, fehler[]). Jeder Lauftyp registriert einen Ausführer;
// beim Backend-Start nimmt nimmOffeneLaeufeAuf() Läufe mit status='laeuft' wieder
// auf. Die Ausführer sind idempotent: bereits gespeicherte Ergebnisse (PL-Zeilen,
// fertige Creative-Varianten, textfreie Basisbilder) werden übersprungen bzw.
// wiederverwendet, es wird nichts doppelt bezahlt.
//
// Abschluss/Fehler → interne Team-Mail mit Link zur Galerie (einmalig, mail_gesendet_at).

import { supabase } from './supabase.js';
import { sendTeamAlertMail } from './mail.js';

const INSIDE_BASE = process.env.INSIDE_BASE_URL || 'https://inside.talent-one.de';
const MAX_VERSUCHE = 3; // so oft nach Neustart wieder aufnehmen, dann aufgeben

export const LAUF_TYP_LABEL = { uebersetzung: 'Übersetzung', creatives: 'Creative-Generierung' };
const SPRACH_KURZ = { pl: 'PL', de: 'DE' };

const ausfuehrer = new Map(); // typ → async (lauf) => void
const imProzess = new Set();  // lauf.id, die in DIESEM Prozess gerade laufen

export function registriereLaufTyp(typ, fn) { ausfuehrer.set(typ, fn); }

export function laufTitel(lauf) {
  if (lauf?.typ === 'uebersetzung') return `${SPRACH_KURZ[lauf.params?.sprache] || (lauf.params?.sprache || '').toUpperCase()}-Übersetzung`;
  return LAUF_TYP_LABEL[lauf?.typ] || 'Lauf';
}

export async function starteLauf({ job_id, typ, gesamt, params = {}, gestartet_von = null }) {
  const { data, error } = await supabase.from('talentone_laeufe')
    .insert({ job_id, typ, gesamt, params, gestartet_von, status: 'laeuft' })
    .select().single();
  if (error) throw new Error(`Lauf anlegen fehlgeschlagen: ${error.message}`);
  return data;
}

export async function aktiverLauf(job_id, typ) {
  const { data } = await supabase.from('talentone_laeufe').select('*')
    .eq('job_id', job_id).eq('typ', typ).eq('status', 'laeuft')
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  return data || null;
}

export async function letzterLauf(job_id, typ) {
  const { data } = await supabase.from('talentone_laeufe').select('*')
    .eq('job_id', job_id).eq('typ', typ)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  return data || null;
}

// Fortschritt schreiben — nur solange der Lauf läuft (ein im Tool abgebrochener Lauf
// behält seinen Abbruch-Vermerk; den Endstand trägt beendeLauf nach).
export async function aktualisiereLauf(id, patch) {
  const { error } = await supabase.from('talentone_laeufe')
    .update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).eq('status', 'laeuft');
  if (error) console.warn('[laeufe] update', id.slice(0, 8), error.message);
}

/** Lauf abschließen. Status: fertig, außer es kam gar nichts durch → fehler.
    Greift nur, solange der Lauf noch 'laeuft' — ein im Tool abgebrochener Lauf
    behält 'abgebrochen' (Zwischenstand wird trotzdem mitgeschrieben). */
export async function beendeLauf(id, { fertig, gesamt, fehler = [], ergebnis, status } = {}) {
  const endStatus = status || ((fertig || 0) === 0 && (fehler.length || (gesamt || 0) > 0) ? 'fehler' : 'fertig');
  const jetzt = new Date().toISOString();
  const patch = { status: endStatus, beendet_at: jetzt, fehler, updated_at: jetzt };
  if (fertig != null) patch.fertig = fertig;
  if (gesamt != null) patch.gesamt = gesamt;
  if (ergebnis !== undefined) patch.ergebnis = ergebnis;
  const { data: geaendert, error } = await supabase.from('talentone_laeufe')
    .update(patch).eq('id', id).eq('status', 'laeuft').select('*');
  if (error) console.warn('[laeufe] beenden', id.slice(0, 8), error.message);
  const lauf = geaendert?.[0];
  if (!lauf) {
    // Schon beendet (z. B. im Tool abgebrochen): nur den Endstand nachtragen.
    const nach = { updated_at: jetzt };
    if (fertig != null) nach.fertig = fertig;
    if (ergebnis !== undefined) nach.ergebnis = ergebnis;
    await supabase.from('talentone_laeufe').update(nach).eq('id', id);
    return null;
  }
  await sendeLaufMail(lauf).catch(err => console.warn('[laeufe] mail', err.message));
  return lauf;
}

/** Wurde der Lauf inzwischen beendet/abgebrochen? Ausführer prüfen das vor jedem Schritt. */
export async function istBeendet(id) {
  const { data } = await supabase.from('talentone_laeufe').select('status').eq('id', id).maybeSingle();
  return !data || data.status !== 'laeuft';
}

/** Im Tool bewusst abbrechen: status='abgebrochen', wird beim Start NICHT wieder
    aufgenommen. Der laufende Schritt (ein Bild) wird noch fertig und gespeichert,
    danach startet kein weiterer. Keine Team-Mail (wer abbricht, weiß es). */
export async function brichLaufAb(id, { von = null } = {}) {
  const { data: lauf } = await supabase.from('talentone_laeufe').select('*').eq('id', id).maybeSingle();
  if (!lauf) return { status: 404, error: 'Lauf nicht gefunden.' };
  if (lauf.status !== 'laeuft') return { status: 409, error: `Lauf ist schon beendet (${lauf.status}).`, lauf };
  const jetzt = new Date().toISOString();
  const { data } = await supabase.from('talentone_laeufe').update({
    status: 'abgebrochen', beendet_at: jetzt, updated_at: jetzt, mail_gesendet_at: jetzt,
    fehler: [...(Array.isArray(lauf.fehler) ? lauf.fehler : []), { fehler: `Im Tool abgebrochen${von ? ` von ${von}` : ''}.` }],
  }).eq('id', id).eq('status', 'laeuft').select('*');
  if (!data?.length) return { status: 409, error: 'Lauf ist inzwischen beendet.' };
  console.log(`[laeufe] ${lauf.typ} ${id.slice(0, 8)} im Tool abgebrochen${von ? ` von ${von}` : ''} (Stand ${lauf.fertig}/${lauf.gesamt}).`);
  return { lauf: data[0] };
}

/** Ausführer im Hintergrund starten (Fehler landen im Lauf, nie als unhandled rejection). */
export function fuehreAus(lauf) {
  const fn = ausfuehrer.get(lauf.typ);
  if (!fn) return;
  if (imProzess.has(lauf.id)) return;
  imProzess.add(lauf.id);
  (async () => {
    try { await fn(lauf); }
    catch (err) {
      console.error(`[laeufe] ${lauf.typ} ${lauf.id.slice(0, 8)}:`, err.message);
      await beendeLauf(lauf.id, { status: 'fehler', fehler: [...(lauf.fehler || []), { fehler: String(err.message || err).slice(0, 500) }] });
    } finally { imProzess.delete(lauf.id); }
  })();
}

/** Beim Backend-Start: alle Läufe mit status='laeuft' wieder aufnehmen. */
export async function nimmOffeneLaeufeAuf() {
  const { data, error } = await supabase.from('talentone_laeufe').select('*').eq('status', 'laeuft');
  if (error) { console.warn('[laeufe] offene laden:', error.message); return; }
  for (const lauf of data || []) {
    if (!ausfuehrer.has(lauf.typ)) {
      await beendeLauf(lauf.id, { status: 'abgebrochen', fehler: [...(lauf.fehler || []), { fehler: 'Lauftyp unbekannt — nicht wieder aufgenommen.' }] });
      continue;
    }
    if ((lauf.versuche || 1) >= MAX_VERSUCHE) {
      await beendeLauf(lauf.id, { status: 'abgebrochen', fehler: [...(lauf.fehler || []), { fehler: `Nach ${lauf.versuche} Neustarts aufgegeben.` }] });
      continue;
    }
    const versuche = (lauf.versuche || 1) + 1;
    await aktualisiereLauf(lauf.id, { versuche });
    console.log(`[laeufe] nehme ${lauf.typ} ${lauf.id.slice(0, 8)} (job ${lauf.job_id.slice(0, 8)}) wieder auf — Versuch ${versuche}, Stand ${lauf.fertig}/${lauf.gesamt}.`);
    fuehreAus({ ...lauf, versuche });
  }
}

/** Interne Mail bei Abschluss / Fehler — genau einmal je Lauf. */
export async function sendeLaufMail(lauf) {
  if (!lauf || lauf.status === 'laeuft') return;
  // Atomar „reservieren": nur wer mail_gesendet_at von null auf jetzt setzt, sendet.
  const { data: reserviert } = await supabase.from('talentone_laeufe')
    .update({ mail_gesendet_at: new Date().toISOString() })
    .eq('id', lauf.id).is('mail_gesendet_at', null).select('id');
  if (!reserviert?.length) return;

  const { data: job } = await supabase.from('talentone_jobs').select('id, stelle, kunde_id').eq('id', lauf.job_id).maybeSingle();
  const { data: kunde } = job?.kunde_id
    ? await supabase.from('talentone_kunden').select('firmenname').eq('id', job.kunde_id).maybeSingle()
    : { data: null };
  const titel = laufTitel(lauf);
  const wo = [job?.stelle, kunde?.firmenname].filter(Boolean).join(' · ') || 'Stelle';
  const fehler = Array.isArray(lauf.fehler) ? lauf.fehler : [];
  const ok = lauf.status === 'fertig';
  const icon = ok ? (fehler.length ? '⚠️' : '✅') : '❌';
  const stand = `${lauf.fertig}/${lauf.gesamt} fertig${fehler.length ? `, ${fehler.length} Fehler` : ''}`;
  const fehlerText = fehler.slice(0, 3).map(f => `${f.creative_id ? f.creative_id.slice(0, 8) + ': ' : ''}${f.fehler}`).join(' | ');
  const lead = ok
    ? `${titel} für ${wo} ist abgeschlossen: ${stand}.${fehlerText ? ` Fehler: ${fehlerText}` : ''} Alles bleibt Entwurf.`
    : `${titel} für ${wo} ist ${lauf.status === 'abgebrochen' ? 'abgebrochen' : 'fehlgeschlagen'} (${stand}).${fehlerText ? ` Grund: ${fehlerText}` : ''}`;
  await sendTeamAlertMail({
    subject: `${icon} ${titel} ${ok ? 'fertig' : 'fehlgeschlagen'} — ${job?.stelle || 'Stelle'} (${stand})`,
    headline: `${titel} ${ok ? 'fertig' : (lauf.status === 'abgebrochen' ? 'abgebrochen' : 'fehlgeschlagen')}`,
    lead,
    linkUrl: job?.kunde_id ? `${INSIDE_BASE}/kunden/${job.kunde_id}/jobs/${job.id}/creatives` : null,
    linkLabel: 'Zur Creative-Galerie',
    extraTo: /@/.test(lauf.gestartet_von || '') && !/harness@/.test(lauf.gestartet_von) ? [lauf.gestartet_von] : [],
  });
}

/** Liste für Badges (Stellen-Kopf, Topbar, Heute): laufende + kürzlich beendete. */
export async function ladeLaeufe({ job_id = null, seitStunden = 24 } = {}) {
  const seit = new Date(Date.now() - seitStunden * 3600 * 1000).toISOString();
  let q = supabase.from('talentone_laeufe')
    .select('id, job_id, typ, status, gesamt, fertig, fehler, params, created_at, updated_at, beendet_at')
    .or(`status.eq.laeuft,created_at.gte.${seit}`)
    .order('created_at', { ascending: false }).limit(50);
  if (job_id) q = q.eq('job_id', job_id);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const laeufe = data || [];
  const jobIds = [...new Set(laeufe.map(l => l.job_id))];
  let jobs = {};
  if (jobIds.length) {
    const { data: js } = await supabase.from('talentone_jobs').select('id, stelle, kunde_id').in('id', jobIds);
    const kundenIds = [...new Set((js || []).map(j => j.kunde_id).filter(Boolean))];
    const { data: ks } = kundenIds.length
      ? await supabase.from('talentone_kunden').select('id, firmenname').in('id', kundenIds)
      : { data: [] };
    const kMap = Object.fromEntries((ks || []).map(k => [k.id, k.firmenname]));
    jobs = Object.fromEntries((js || []).map(j => [j.id, { stelle: j.stelle, kunde_id: j.kunde_id, firmenname: kMap[j.kunde_id] || null }]));
  }
  return laeufe.map(l => ({
    id: l.id, job_id: l.job_id, typ: l.typ, status: l.status, titel: laufTitel(l),
    gesamt: l.gesamt, fertig: l.fertig, fehler_anzahl: Array.isArray(l.fehler) ? l.fehler.length : 0,
    sprache: l.params?.sprache || null,
    created_at: l.created_at, beendet_at: l.beendet_at,
    stelle: jobs[l.job_id]?.stelle || null, kunde_id: jobs[l.job_id]?.kunde_id || null, firmenname: jobs[l.job_id]?.firmenname || null,
  }));
}

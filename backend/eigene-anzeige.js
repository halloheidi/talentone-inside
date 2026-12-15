// Modus „Eigene Anzeige“ (Creatives V2): Foto + Typografie, keine KI-Szene.
//   1. ladeAusgangslage(jobId)  → Karte: Stellenfakten, CTR/CPL, laufende Creatives, Fotos
//   2. entwirfMotive(...)        → Assistent (Briefing als System-Prompt) liefert 4 Motive als JSON
//   3. renderMotiv(...)          → je Motiv 1:1 / 4:5 / 9:16 über renderEigeneAnzeige (text-overlay.js)
// Fotos ohne Freigabe werden gerendert, aber mit rotem Banner und Versandsperre markiert.

import sharp from 'sharp';
import { supabase } from './supabase.js';
import { fetchAsBuffer, uploadBuffer } from './storage.js';
import { STORAGE_BUCKET, generateTextfreiesMotiv } from './imagegen.js';
import { freistellerVerfuegbar, getOrCreateFreisteller } from './bg-removal.js';
import { identitaet } from './identitaet.js';
import { callClaudeWithRetry, parseJsonContent } from './claude.js';
import { extractLogoPalette } from './logo-farben.js';
import { isHex, pickFillColor } from './creative-ci.js';
import { renderEigeneAnzeige, EIGENE_ANZEIGE_VORLAGEN, eaMix } from './text-overlay.js';
import { briefingSystemPrompt } from './eigene-anzeige-briefing.js';

export const EA_MODELL = 'claude-sonnet-4-6';
const PREIS = { input: 3, output: 15 }; // USD je Mio. Token
export const EA_FORMATE = ['quadrat', 'feed', 'story'];
const KLEIN_PX = 1000;
const CTR_WARN = 0.30;

// ─── Farben ───
function hsl(hex) {
  const n = parseInt(hex.slice(1), 16); const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b); const l = (max + min) / 2;
  return { l, c: (max - min) * 255 };
}

/** Haupt- und Akzentfarbe exakt aus dem CI; ohne hinterlegte Farben aus dem Logo. Nie Standard-Rot. */
export async function ermittleFarben(kunde) {
  const f = kunde?.farben || {};
  const cands = [f.primaer, f.sekundaer, f.akzent].filter(isHex);
  if (cands.length) {
    const haupt = pickFillColor(f, cands[0]);
    const rest = cands.filter(c => c.toLowerCase() !== haupt.toLowerCase());
    const akzent = rest.find(c => hsl(c).l > hsl(haupt).l + 0.15) || rest[0] || eaMix(haupt, '#ffffff', 0.62);
    return { haupt, akzent, quelle: 'kunde.farben', warnung: null };
  }
  const logoUrl = kunde?.logo_transparent_url || kunde?.logo_url;
  if (logoUrl) {
    try {
      const { farben } = await extractLogoPalette((await fetchAsBuffer(logoUrl)).buffer, { maxColors: 6 });
      const nutzbar = (farben || []).map(x => x.hex).filter(h => hsl(h).l < 0.92);
      const bunt = nutzbar.filter(h => hsl(h).c >= 40);
      const haupt = bunt.filter(h => hsl(h).l < 0.6).sort((a, b) => hsl(a).l - hsl(b).l)[0] || bunt[0] || nutzbar[0];
      if (bunt.length) {
        const akzent = bunt.find(h => h !== haupt && hsl(h).l > hsl(haupt).l + 0.15) || eaMix(haupt, '#ffffff', 0.62);
        return { haupt, akzent, quelle: 'logo', warnung: 'Keine Firmenfarben in der Akte: Farben aus dem Logo abgeleitet. Bitte prüfen und in der Kundenakte eintragen.' };
      }
      // Logo ohne Farbe (z. B. schwarz-weiß): dunkelste Logofarbe, sonst neutral. Nie Hellgrau als Fläche.
      const dunkel = nutzbar.filter(h => hsl(h).l < 0.35).sort((x, y) => hsl(x).l - hsl(y).l)[0];
      return { haupt: dunkel || '#1f2937', akzent: '#d1d5db', quelle: 'neutral', warnung: 'Keine Firmenfarben in der Akte und das Logo hat keine Farbe: neutrale Farben. Bitte Firmenfarben (z. B. von der Fahrzeugbeschriftung) in der Kundenakte eintragen.' };
    } catch (err) { console.warn('[eigene-anzeige] Logo-Palette:', err.message); }
  }
  return { haupt: '#1f2937', akzent: '#d1d5db', quelle: 'neutral', warnung: 'Keine Firmenfarben und kein Logo: neutrale Farben.' };
}

// ─── Stellenfakten ───
const rx = (re, ...texte) => texte.filter(Boolean).some(t => re.test(String(t)));
function stellenFakten(job, kunde) {
  const fd = job.formdata_komplett || {};
  const benefits = [...new Set([...(job.benefits || []), ...(Array.isArray(fd.benefits_zusatz) ? fd.benefits_zusatz : fd.benefits_zusatz ? [fd.benefits_zusatz] : [])].map(String).filter(Boolean))];
  const alles = [benefits.join(' · '), job.besonderheiten, fd.unterschied, fd.unternehmenskultur, job.arbeitszeit, job.arbeitszeiten].filter(Boolean).join(' \n ');
  const jaNein = (neinRe, jaRe) => rx(neinRe, alles) ? 'nein' : rx(jaRe, alles) ? 'ja' : 'unbekannt';
  return {
    benefits,
    arbeitszeit: job.arbeitszeit || job.arbeitszeiten || (rx(/nachmittag/i, alles) ? 'in der Regel nachmittags zu Hause (laut Besonderheiten)' : null),
    firmenwagen: rx(/firmen(wagen|fahrzeug|auto)|dienstwagen/i, alles) ? 'ja' : 'unbekannt',
    notdienst: jaNein(/kein(en)?\s+(notdienst|bereitschaft)/i, /notdienst|bereitschaft/i),
    wochenende: jaNein(/kein(e)?\s+wochenend/i, /wochenend/i),
    montage: rx(/montage/i, alles) ? (rx(/reisen|bundesweit|deutschlandweit|quer durch/i, alles) ? 'ja, mit gelegentlichen Reisen (siehe Besonderheiten)' : 'ja') : 'unbekannt',
    team: fd.mitarbeiter_anzahl || null,
    ansprache: (kunde?.anrede_form || 'du') === 'sie' ? 'Sie' : 'du',
    gehalt: job.gehalt || null,
    besonderheiten: job.besonderheiten || null,
    unterschied: fd.unterschied || null,
    unternehmenskultur: fd.unternehmenskultur || null,
  };
}

// ─── Kampagne: CTR/CPL erste 14 Tage gegen letzte 30 Tage ───
function summe(rows) {
  const s = rows.reduce((a, r) => ({ spend: a.spend + Number(r.spend || 0), imp: a.imp + Number(r.impressions || 0), clk: a.clk + Number(r.clicks || 0), leads: a.leads + Number(r.leads || 0) }), { spend: 0, imp: 0, clk: 0, leads: 0 });
  return s;
}
const isoTag = d => d.toISOString().slice(0, 10);

async function kampagnenZahlen(jobId) {
  const { data: kamps = [] } = await supabase.from('talentone_meta_kampagnen')
    .select('meta_campaign_id, name, effective_status, meta_start_time, ignoriert').eq('job_id', jobId);
  const nutzbar = (kamps || []).filter(k => !k.ignoriert);
  if (!nutzbar.length) return null;
  const aktiv = nutzbar.filter(k => k.effective_status === 'ACTIVE');
  const k = (aktiv.length ? aktiv : nutzbar).sort((a, b) => String(b.meta_start_time).localeCompare(String(a.meta_start_time)))[0];
  const { data: rows = [] } = await supabase.from('talentone_meta_insights')
    .select('datum, spend, impressions, clicks, leads').eq('meta_campaign_id', k.meta_campaign_id).order('datum');
  if (!rows?.length) return { kampagne: k.name, status: k.effective_status, keine_daten: true };
  const start = new Date(rows[0].datum + 'T00:00:00Z');
  const ende14 = isoTag(new Date(start.getTime() + 13 * 864e5));
  const ab30 = isoTag(new Date(Date.now() - 30 * 864e5));
  const z1 = rows.filter(r => r.datum <= ende14), z2 = rows.filter(r => r.datum > ab30);
  // Leads: Meta-Leads, sonst eingegangene Bewerbungen im Zeitraum (Quelle wird angegeben).
  const bewImZeitraum = async (von, bis) => {
    const { count } = await supabase.from('talentone_bewerbungen').select('id', { count: 'exact', head: true })
      .eq('job_id', jobId).gte('created_at', von + 'T00:00:00Z').lte('created_at', bis + 'T23:59:59Z');
    return count || 0;
  };
  const block = async (zr, von, bis) => {
    const s = summe(zr);
    const leadsQuelle = s.leads > 0 ? 'meta' : 'bewerbungen';
    const leads = s.leads > 0 ? s.leads : await bewImZeitraum(von, bis);
    return {
      von, bis, ausgaben: Math.round(s.spend * 100) / 100, impressionen: s.imp, klicks: s.clk, leads, leads_quelle: leadsQuelle,
      ctr: s.imp ? Math.round((s.clk / s.imp) * 10000) / 100 : null,
      cpl: leads ? Math.round((s.spend / leads) * 100) / 100 : null,
    };
  };
  const erste14 = await block(z1, rows[0].datum, ende14);
  const letzte30 = await block(z2, ab30, isoTag(new Date()));
  const ctrAenderung = erste14.ctr && letzte30.ctr != null ? (letzte30.ctr - erste14.ctr) / erste14.ctr : null;
  const cplAenderung = erste14.cpl && letzte30.cpl != null ? (letzte30.cpl - erste14.cpl) / erste14.cpl : null;
  return {
    kampagne: k.name, status: k.effective_status, erste14, letzte30,
    ctr_aenderung_pct: ctrAenderung == null ? null : Math.round(ctrAenderung * 1000) / 10,
    cpl_aenderung_pct: cplAenderung == null ? null : Math.round(cplAenderung * 1000) / 10,
    warnung: ctrAenderung != null && ctrAenderung < -CTR_WARN
      ? `CTR um ${Math.abs(Math.round(ctrAenderung * 100))} % gefallen (${erste14.ctr} % → ${letzte30.ctr} %): Anzeigen ausgelutscht, neue Botschaften nötig.`
      : null,
  };
}

// ─── Laufende Creatives und ihre Botschaft ───
export function botschaftVon(c) {
  const rs = c.render_spec || {};
  const t = rs.motiv?.ueberschrift || rs.slots?.hook || rs.slots?.textblock || rs.hook
    || (String(c.prompt || '').match(/Hook:\s*"([^"]+)"/) || [])[1] || null;
  return t ? String(t).replace(/\*/g, '').replace(/\s+/g, ' ').trim() : null;
}
async function laufendeCreatives(jobId) {
  const { data = [] } = await supabase.from('talentone_creatives')
    .select('id, format, typ, prompt, render_spec, bild_url, created_at, status')
    .eq('job_id', jobId).neq('archiviert', true).order('created_at', { ascending: false });
  const gruppen = new Map();
  for (const c of data || []) {
    const b = botschaftVon(c) || '(Botschaft nicht hinterlegt, im Bild)';
    const g = gruppen.get(b) || { botschaft: b, anzahl: 0, formate: new Set(), beispiel_url: c.bild_url, bilder: [], ohne_text: !botschaftVon(c), modus: c.render_spec?.kind || (c.typ === 'video' ? 'video' : 'ki') };
    g.anzahl++; g.formate.add(c.format);
    if (c.format === 'quadrat' && c.typ !== 'video' && g.bilder.length < 8) g.bilder.push(c.bild_url);
    gruppen.set(b, g);
  }
  return [...gruppen.values()].map(g => ({ ...g, formate: [...g.formate] }));
}

// ─── Fotos: Auflösung + Freigaben ───
export function fotoFreigabe(r) {
  if (r.kunde_freigabe === 'nein' || r.werbefreigabe === 'nein') return { status: 'gesperrt', text: 'Freigabe abgelehnt, nicht verwenden' };
  const werbung = r.kunde_freigabe === 'ja' || r.werbefreigabe === 'ja';
  const personen = r.hat_person === false || r.personen_zustimmung === true;
  if (werbung && personen) return { status: 'ok', text: 'freigegeben' };
  const fehlt = [!werbung && 'Werbefreigabe', !personen && 'Personenfreigabe'].filter(Boolean);
  return { status: 'fehlt', text: `${fehlt.join(' + ')} fehlt` };
}
async function fotos(kundeId) {
  const { data = [] } = await supabase.from('talentone_referenzbilder')
    .select('id, bild_url, label, beschreibung, typ, kunde_freigabe, werbefreigabe, hat_person, personen_zustimmung, ki_verarbeitung_erlaubt')
    .eq('kunde_id', kundeId).order('created_at', { ascending: false });
  const out = [];
  for (const r of data || []) {
    let breite = null, hoehe = null;
    try { const m = await sharp((await fetchAsBuffer(r.bild_url)).buffer).metadata(); breite = m.width; hoehe = m.height; if ((m.orientation || 1) >= 5) [breite, hoehe] = [hoehe, breite]; }
    catch { /* nicht ladbar → ohne Auflösung */ }
    out.push({
      id: r.id, kunde_id: kundeId, bild_url: r.bild_url, label: r.label || r.beschreibung || null, hat_person: r.hat_person, ki_erlaubt: r.ki_verarbeitung_erlaubt !== false,
      breite, hoehe, klein: breite != null && breite < KLEIN_PX,
      kunde_freigabe: r.kunde_freigabe || null, werbefreigabe: r.werbefreigabe || 'ungeklaert', personen_zustimmung: !!r.personen_zustimmung,
      freigabe: fotoFreigabe(r),
    });
  }
  return out;
}

/** Ausgangslage-Karte für eine Stelle. */
export async function ladeAusgangslage(jobId) {
  const { data: job } = await supabase.from('talentone_jobs').select('*').eq('id', jobId).maybeSingle();
  if (!job) { const e = new Error('Stelle nicht gefunden.'); e.status = 404; throw e; }
  const { data: kundeEcht } = await supabase.from('talentone_kunden').select('*').eq('id', job.kunde_id).maybeSingle();
  const kunde = identitaet(job, kundeEcht);
  const [kampagne, creatives, fotoListe, farben] = await Promise.all([
    kampagnenZahlen(job.id), laufendeCreatives(job.id), fotos(job.kunde_id), ermittleFarben(kunde),
  ]);
  return {
    job: { id: job.id, stelle: job.stelle, ort: job.region || null },
    kunde: { id: kunde?.id, name: kunde?.firmenname, logo_url: kunde?.logo_transparent_url || kunde?.logo_url || null, anrede: kunde?.anrede_form || 'du' },
    fakten: stellenFakten(job, kunde),
    kampagne, creatives, fotos: fotoListe, farben,
    faehig: { ki_bilder: !kundeEcht?.keine_ki_bilder, freistellen: freistellerVerfuegbar() },
  };
}

// Kompakte Textfassung der Karte für den Assistenten (keine URLs, keine personenbezogenen Daten).
function ausgangslageAlsText(a) {
  const f = a.fakten;
  const z = a.kampagne;
  const zeile = (b) => b ? `Ausgaben ${b.ausgaben} €, Impressionen ${b.impressionen}, Klicks ${b.klicks}, CTR ${b.ctr ?? '–'} %, Leads ${b.leads} (${b.leads_quelle === 'meta' ? 'Meta' : 'Bewerbungen'}), CPL ${b.cpl ?? '–'} €` : '–';
  return [
    `STELLE: ${a.job.stelle} · ORT: ${a.job.ort || 'unbekannt'} · KUNDE: ${a.kunde.name} · Ansprache: ${f.ansprache}`,
    `BENEFITS (belegt): ${f.benefits.join(' · ') || '–'}`,
    `Arbeitszeit: ${f.arbeitszeit || 'unbekannt'} · Firmenwagen: ${f.firmenwagen} · Notdienst: ${f.notdienst} · Wochenende: ${f.wochenende} · Montage: ${f.montage} · Team: ${f.team || 'unbekannt'}`,
    f.besonderheiten ? `Besonderheiten: ${f.besonderheiten}` : null,
    f.unterschied ? `Unterschied zu anderen Betrieben: ${f.unterschied}` : null,
    f.unternehmenskultur ? `Kultur: ${f.unternehmenskultur}` : null,
    z && !z.keine_daten ? `KAMPAGNE (${z.status}): erste 14 Tage: ${zeile(z.erste14)} | letzte 30 Tage: ${zeile(z.letzte30)} | CTR-Änderung ${z.ctr_aenderung_pct ?? '–'} %${z.warnung ? ` — WARNUNG: ${z.warnung}` : ''}` : 'KAMPAGNE: keine Zahlen',
    `LAUFENDE CREATIVES (Botschaften): ${a.creatives.map(c => c.ohne_text ? `${c.anzahl} Creatives ohne hinterlegten Text (Botschaft nur im Bild, unbekannt)` : `„${c.botschaft}“ (${c.anzahl}×)`).join('; ') || 'keine'}`,
    `KI-BILDER: ${a.faehig?.ki_bilder === false ? 'für diesen Kunden NICHT erlaubt (bildquelle ki verboten)' : 'erlaubt'}`,
    `FOTOS:\n${a.fotos.map(p => `- id ${p.id}: ${p.label || 'ohne Beschreibung'}; ${p.breite ? `${p.breite}×${p.hoehe}px${p.klein ? ' (KLEIN, unter 1000 px)' : ''}` : 'Auflösung unbekannt'}; Person: ${p.hat_person === true ? 'ja' : p.hat_person === false ? 'nein' : 'unbekannt'}; Freigabe: ${p.freigabe.text}`).join('\n') || 'keine'}`,
  ].filter(Boolean).join('\n');
}

const FLOSKELN = /werde teil|teil unseres teams|wir suchen dich|verstärke unser team|komm ins team/i;

/** Motiv säubern und gegen Fotos/Vorlagen prüfen (Assistent-Ausgabe ist nur ein Entwurf). */
export function normalisiereMotiv(m, a) {
  const fotoById = new Map(a.fotos.map(p => [p.id, p]));
  const fotoName = (id) => { const p = a.fotos.find(x => x.id === id || x.id.startsWith(id)); return p ? `Foto „${p.label || 'ohne Beschreibung'}“${p.breite ? ` (${p.breite} px)` : ''}` : id; };
  const hinweise = (Array.isArray(m?.hinweise) ? m.hinweise.map(String).filter(Boolean) : [])
    .map(h => h.replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\b/gi, id => fotoName(id.toLowerCase())));
  let vorlage = EIGENE_ANZEIGE_VORLAGEN.includes(m?.vorlage) ? m.vorlage : 'nur_typo';
  let bildquelle = BILDQUELLEN.includes(m?.bildquelle) ? m.bildquelle : 'original';
  const szene = String(m?.szene || '').trim();
  const kiBildUrl = eigeneUrl(m?.ki_bild_url) ? m.ki_bild_url : null;
  if (bildquelle === 'ki' && a.faehig && !a.faehig.ki_bilder) { bildquelle = 'original'; hinweise.push('KI-Bilder sind für diesen Kunden deaktiviert.'); }
  let bildwahl = bildquelle !== 'ki' && m?.bildwahl && fotoById.has(m.bildwahl) ? m.bildwahl : null;
  if (bildwahl && fotoById.get(bildwahl).freigabe.status === 'gesperrt') { hinweise.push('Gewähltes Foto ist gesperrt, Motiv ohne Foto.'); bildwahl = null; }
  { const f = bildwahl && a.fotos.find(x => x.id === bildwahl);
    if (f && !f.label && !f.ki_erlaubt && !hinweise.some(h => /Bildinhalt/i.test(h))) hinweise.push('Foto ohne Beschreibung gewählt: Bildinhalt prüfen (Arbeitsfoto oder Grafik?).'); }
  const kiOk = bildquelle === 'ki' && (kiBildUrl || szene);
  if (vorlage === 'foto_oben' && !bildwahl && !kiOk) { vorlage = 'nur_typo'; hinweise.push('Kein nutzbares Foto gewählt, Vorlage auf „nur Typo“ umgestellt.'); }
  if (vorlage !== 'foto_oben') bildwahl = null;
  if (bildquelle === 'ki' && vorlage === 'foto_oben') hinweise.push('KI-Bild ohne echte Personen: kein Freigabe-Banner. Vor Versand prüfen, dass im Bild keine Schrift entstanden ist.');
  const foto = bildwahl ? fotoById.get(bildwahl) : null;
  if (foto?.freigabe.status === 'fehlt' && !hinweise.some(h => /freigabe/i.test(h))) hinweise.push(`Foto: ${foto.freigabe.text}. Nicht versenden, bis geklärt.`);
  if (foto?.klein) hinweise.push(`Foto nur ${foto.breite} px breit, wirkt im Streifen eventuell unscharf.`);
  const ueberschrift = String(m?.ueberschrift || '').trim();
  const woerter = ueberschrift.replace(/\*/g, '').split(/\s+/).filter(Boolean).length;
  if (woerter > 6) hinweise.push(`Überschrift hat ${woerter} Wörter (Ziel: max. 6).`);
  if (FLOSKELN.test(ueberschrift)) hinweise.push('Überschrift enthält eine Floskel.');
  const benefits = (Array.isArray(m?.benefits) ? m.benefits : []).map(s => String(s).trim()).filter(Boolean).slice(0, 3);
  const kacheln = vorlage === 'kacheln'
    ? (Array.isArray(m?.kacheln) ? m.kacheln : []).map(k => (typeof k === 'string' ? { titel: k } : { titel: String(k?.titel || '').trim(), zusatz: String(k?.zusatz || '').trim() || undefined })).filter(k => k.titel).slice(0, 6)
    : [];
  return {
    idee: String(m?.idee || '').trim() || null,
    ueberschrift, unterzeile: String(m?.unterzeile || '').trim(),
    benefits, kacheln,
    fusszeile: String(m?.fusszeile || '').trim() || [a.job.ort, 'Vollzeit', 'm/w/d'].filter(Boolean).join(' · '),
    button: String(m?.button || '').trim() || 'In 2 Minuten bewerben →',
    bildwahl, vorlage, hinweise: [...new Set(hinweise)],
    bildquelle: vorlage === 'foto_oben' ? bildquelle : 'original',
    bild_verbessert_url: vorlage === 'foto_oben' && bildquelle === 'verbessert' && eigeneUrl(m?.bild_verbessert_url) ? m.bild_verbessert_url : null,
    ki_bild_url: vorlage === 'foto_oben' && bildquelle === 'ki' ? kiBildUrl : null,
    szene: szene || null,
    kicker: vorlage === 'kacheln' ? [a.job.stelle?.split(' ').pop(), a.job.ort?.split(/[ ,(]/)[0]].filter(Boolean).join(' · ') : a.job.stelle,
    stelle: a.job.stelle, firma: a.kunde.name,
  };
}

/** Assistent: 4 Motive als Entwurf. */
export async function entwirfMotive(a, { wunsch = '' } = {}) {
  const system = briefingSystemPrompt({ kunde: a.kunde.name, stelle: a.job.stelle, ort: a.job.ort || '', anrede: a.kunde.anrede });
  const user = `AUSGANGSLAGE (vom Tool geprüft):\n${ausgangslageAlsText(a)}${wunsch ? `\n\nWUNSCH DES TEAMS: ${wunsch}` : ''}\n\nEntwirf jetzt die 4 Motive als JSON.`;
  // Vorschaubilder (klein, JPEG) damit der Assistent den Bildinhalt kennt. Nur Fotos, die
  // extern (KI) verarbeitet werden dürfen und nicht vom Kunden gesperrt sind.
  const content = [];
  for (const p of a.fotos.filter(f => f.ki_erlaubt && f.freigabe.status !== 'gesperrt').slice(0, 12)) {
    try {
      const jpg = await sharp((await fetchAsBuffer(p.bild_url)).buffer).rotate().resize(384, 384, { fit: 'inside' }).jpeg({ quality: 70 }).toBuffer();
      content.push({ type: 'text', text: `Foto id ${p.id}:` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpg.toString('base64') } });
    } catch { /* Bild nicht ladbar → nur Text */ }
  }
  if (content.length) content.unshift({ type: 'text', text: 'VORSCHAU DER FOTOS (Bildinhalt für die Bildwahl; Beschreibungen in der Akte können ungenau sein):' });
  content.push({ type: 'text', text: user });
  const data = await callClaudeWithRetry({ model: EA_MODELL, max_tokens: 3000, system, messages: [{ role: 'user', content }] });
  const parsed = parseJsonContent(data);
  const roh = Array.isArray(parsed?.motive) ? parsed.motive : [];
  if (!roh.length) throw new Error('Assistent hat keine Motive geliefert.');
  const usage = data.usage || {};
  const kosten = ((usage.input_tokens || 0) * PREIS.input + (usage.output_tokens || 0) * PREIS.output) / 1e6;
  return {
    motive: roh.slice(0, 4).map(m => normalisiereMotiv(m, a)),
    tokens: { input: usage.input_tokens || 0, output: usage.output_tokens || 0 },
    kosten_usd: Math.round(kosten * 100000) / 100000,
    modell: EA_MODELL,
  };
}

/** Rendert ein Motiv in die gewünschten Formate. Gibt Buffer + Freigabe-Status zurück. */
export async function renderMotiv({ motiv, farben, fotos: fotoListe = [], logoBuffer = null, formate = EA_FORMATE }) {
  const foto = motiv.bildwahl ? fotoListe.find(p => p.id === motiv.bildwahl) : null;
  const quelle = motiv.bildquelle || 'original';
  const url = quelle === 'ki' ? motiv.ki_bild_url
    : quelle === 'verbessert' && motiv.bild_verbessert_url ? motiv.bild_verbessert_url
    : foto?.bild_url;
  const fotoBuffer = motiv.vorlage === 'foto_oben' && url ? (await fetchAsBuffer(url)).buffer : null;
  // Banner nur bei echten Kundenfotos (unverändert oder verbessert), nie beim KI-Bild.
  const freigabeFehlt = quelle !== 'ki' && !!foto && foto.freigabe.status !== 'ok';
  const logoUri = logoBuffer ? `data:image/png;base64,${(await sharp(logoBuffer).png().toBuffer()).toString('base64')}` : null;
  const bilder = [];
  for (const format of formate) {
    const buffer = await renderEigeneAnzeige({ vorlage: motiv.vorlage, format, motiv, farben, fotoBuffer, logoUri, freigabeFehlt });
    bilder.push({ format, buffer });
  }
  return { bilder, freigabeFehlt, foto };
}

/** Darf ein Creative an Kunden/Meta raus? Eigene Anzeigen mit fehlender Fotofreigabe nicht. */
export function versandGesperrt(c) {
  return !!(c?.render_spec && c.render_spec.kind === 'eigene_anzeige' && c.render_spec.freigabe_fehlt);
}

export const BILDQUELLEN = ['original', 'verbessert', 'ki'];
const STORAGE_PREFIX = `/storage/v1/object/public/${STORAGE_BUCKET}/eigene-anzeige/`;
/** Nur Bilder akzeptieren, die dieses Modul selbst abgelegt hat (keine fremden URLs vom Client). */
function eigeneUrl(u) {
  return typeof u === 'string' && u.startsWith(process.env.SUPABASE_URL || '\u0000') && u.includes(STORAGE_PREFIX);
}

/**
 * Bildquelle b) „Kundenfoto verbessert“ — rein lokal, Personen bleiben pixelgleich
 * (kein generatives Modell): Hochskalieren (Lanczos), leichtes Entrauschen + Nachschärfen,
 * Lichtkorrektur (Tonwert-Normalisierung). Optional Freistellen: Person per remove.bg
 * (echtes Matting) vor den weichgezeichneten Original-Hintergrund setzen.
 * Das Original in der Akte bleibt unverändert; das Ergebnis liegt unter eigene-anzeige/.
 */
export async function verbessereFoto({ foto, jobId, freistellen = true }) {
  if (!foto) throw new Error('Foto fehlt.');
  if (foto.freigabe?.status === 'gesperrt') throw new Error('Dieses Foto hat der Kunde gesperrt.');
  const { buffer: roh } = await fetchAsBuffer(foto.bild_url);
  const meta = await sharp(roh).rotate().metadata();
  const breite = (meta.orientation || 1) >= 5 ? meta.height : meta.width;
  const schritte = [];
  const ziel = Math.min(Math.max(breite, 2160), breite * 4);
  let img = sharp(roh).rotate();
  if (ziel > breite) { img = img.resize({ width: Math.round(ziel), kernel: 'lanczos3' }); schritte.push(`Hochskaliert ${breite} → ${Math.round(ziel)} px`); }
  img = img.blur(0.6).sharpen({ sigma: 1.1, m1: 0.6, m2: 2.2 });
  schritte.push('Entrauscht und nachgeschärft');
  img = img.normalise({ lower: 1, upper: 99 }).modulate({ brightness: 1.02, saturation: 1.05 });
  schritte.push('Licht und Kontrast korrigiert');
  let out = await img.png().toBuffer();
  let freigestellt = false; let hinweis = null;
  if (freistellen) {
    if (foto.hat_person === false) hinweis = 'Freistellen übersprungen: Foto ohne Personen.';
    else if (!foto.ki_erlaubt) hinweis = 'Freistellen übersprungen: externe Verarbeitung für dieses Foto nicht erlaubt.';
    else if (!freistellerVerfuegbar()) hinweis = 'Freistellen nicht verfügbar (remove.bg-Schlüssel fehlt).';
    else {
      const f = await getOrCreateFreisteller({ id: foto.id, bild_url: foto.bild_url, kunde_id: foto.kunde_id });
      if (!f.ok) hinweis = `Freistellen fehlgeschlagen: ${f.reason}`;
      else {
        const m = await sharp(out).metadata();
        const person = await sharp(f.buffer).rotate().resize(m.width, m.height, { fit: 'fill' })
          .normalise({ lower: 1, upper: 99 }).modulate({ brightness: 1.02, saturation: 1.05 }).png().toBuffer();
        const hg = await sharp(out).blur(14).modulate({ brightness: 0.9, saturation: 0.85 }).png().toBuffer();
        out = await sharp(hg).composite([{ input: person }]).png().toBuffer();
        freigestellt = true; schritte.push('Person freigestellt, Hintergrund beruhigt (weichgezeichnet)');
      }
    }
  }
  const key = `eigene-anzeige/${jobId}/verbessert/${foto.id}-${freigestellt ? 'fs' : 'plain'}-${Date.now().toString(36)}.jpg`;
  const jpg = await sharp(out).jpeg({ quality: 90 }).toBuffer();
  const url = await uploadBuffer({ bucket: STORAGE_BUCKET, path: key, buffer: jpg, contentType: 'image/jpeg' });
  return { url, original_url: foto.bild_url, schritte, freigestellt, hinweis };
}

/** Bildquelle c) „KI-Bild ohne Text“: Szene aus Stelle/Branche, textfrei, unter eigene-anzeige/ abgelegt. */
export async function erzeugeKiBild({ job, kunde, szene, jobId }) {
  const text = String(szene || '').trim() || `Authentische Arbeitssituation: ${job?.stelle || 'Fachkraft'} bei der Arbeit, fotorealistisch, natürliches Licht.`;
  const { buffer, prompt } = await generateTextfreiesMotiv({ job, kunde, szene: text });
  const key = `eigene-anzeige/${jobId}/ki/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.png`;
  const url = await uploadBuffer({ bucket: STORAGE_BUCKET, path: key, buffer, contentType: 'image/png' });
  return { url, prompt, szene: text };
}

// Generator für Recruiting-Ad-Copies via Claude Sonnet 4.6.
// Drei Styles: emotional / benefit / kompakt.

import { callClaudeWithRetry, parseJsonContent } from './claude.js';
import { SPRUCH_VERBOTE } from './imagegen.js';
import { freigegebeneStimmenText } from './freigegebene-stimmen.js';

const CLAUDE_MODEL = 'claude-sonnet-4-6';

const BRANCHE_LABEL = {
  handwerk: 'Handwerk & Bau', pflege: 'Pflege & Soziales', einzelhandel: 'Einzelhandel',
  gastro: 'Gastronomie & Hotel', buero: 'Büro & Verwaltung', logistik: 'Logistik & Transport',
};

const STYLE_LABEL = {
  emotional: 'Emotional',
  benefit:   'Benefits',
  kompakt:   'Knackig',
};

export const STYLES = ['emotional', 'benefit', 'kompakt'];
export function isValidStyle(s) { return STYLES.includes(s); }
export function styleLabel(s)   { return STYLE_LABEL[s] || s; }

function joinList(...vals) {
  return vals.flat().filter(v => v && String(v).trim()).join(', ');
}

// Stellenbezeichnung mit (m/w/d) — hängt es an wenn noch nicht vorhanden
function stelleDisplay(stelle) {
  if (!stelle) return 'Mitarbeiter:in (m/w/d)';
  if (/\([mwfd][\/\\mwfd\s\-]+\)/i.test(stelle)) return stelle.trim();
  return `${stelle.trim()} (m/w/d)`;
}

// Nur der Ort — entfernt typische Umkreis-Suffixe (+30km, (30km Umkreis), Umkreis 30km …)
function cleanOrt(region) {
  if (!region) return '';
  return String(region)
    .replace(/\s*[\(\[\+,]\s*\d+\s*km\s*(umkreis)?\s*[\)\]]?/gi, '')
    .replace(/\s*umkreis\s+\d+\s*km/gi, '')
    .replace(/\s*\(\s*umkreis\s*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildBriefing(job, kunde) {
  const fd = job.formdata_komplett || {};
  const benefits = Array.isArray(job.benefits) ? job.benefits : [];
  const branche = BRANCHE_LABEL[kunde?.branche] || kunde?.branche || '';
  return `BRIEFING:
- Firma: ${kunde?.firmenname || '-'}
- Branche: ${branche || '-'}
- Stelle: ${stelleDisplay(job.stelle)}
- Ort (NUR Ort, ohne Umkreis): ${cleanOrt(job.region) || '-'}
- Gehalt: ${job.gehalt || '-'}
- Benefits: ${joinList(benefits, fd.benefits_zusatz) || '-'}
- Besonderheiten der Stelle: ${job.besonderheiten || '-'}
- Was den Arbeitgeber unterscheidet: ${fd.unterschied || '-'}
- Warum Mitarbeiter gerne hier arbeiten: ${fd.mitarbeiter_gerne || '-'}
- Unternehmenskultur: ${fd.unternehmenskultur || '-'}
- Mitarbeiterzahl: ${fd.mitarbeiter_anzahl || '-'}
- Quereinsteiger willkommen: ${job.quereinsteiger ? 'ja' : 'nein'}
- Reisebereitschaft: ${job.reisebereitschaft ? 'ja' : 'nein'}
- Geforderte Ausbildung: ${fd.ausbildung || '-'}
- Soft Skills: ${joinList(fd.soft_skills, fd.soft_skills_zusatz) || '-'}
- Ideale Eigenschaften: ${fd.kandidat_eigenschaften || '-'}`;
}

const STYLE_SPEC = {
  emotional: `STIL: EMOTIONAL / STORY — 130-180 Wörter

ZWINGENDER AUFBAU (jede Sektion mit Leerzeile getrennt):
Zeile 1: 🔥 (oder anderes branchenpassendes Emoji) + ein STARKER Hook-Satz, der zum Stoppen zwingt
[Leerzeile]
2-3 Sätze emotionale Mini-Story — Du-Ansprache, "Stell dir vor…" / "Kennst du das…" / provokante Frage / persönliches Bild
[Leerzeile]
3-5 Benefit-Zeilen, jede beginnt mit ✅ und nennt konkret einen Vorteil (kurz, nicht ganze Sätze)
✅ ...und vieles mehr!
[Leerzeile]
👉 Klare Aufforderung (z.B. "Jetzt bewerben — dauert keine Minute" oder "Schreib uns eine Nachricht")
📍 ${'${region}'} (Standort)`,

  benefit: `STIL: BENEFIT-FOKUSSIERT — 120-160 Wörter

ZWINGENDER AUFBAU:
Zeile 1: 🚀 (oder branchenpassendes Emoji) + "[Stellenbezeichnung] gesucht bei [Firma]!" oder eine andere prägnante Headline
[Leerzeile]
"Das erwartet dich:"
[Leerzeile]
5-7 Benefit-Zeilen, jede mit individuell passendem Emoji am Anfang + konkreter Benefit (kein Standardsatz):
💰 [Vorteil zu Geld]
🚗 [Vorteil zu Mobilität / Auto]
🏖️ [Vorteil zu Urlaub]
📚 [Vorteil zu Weiterbildung]
⏰ [Vorteil zu Arbeitszeit]
[oder andere passende Emojis: 🛠️ 🤝 🏆 🌱 💪 🎯 etc.]
➕ u.v.m.
[Leerzeile]
2 Kontrast-Zeilen (nur wenn Briefing Anlass gibt — sonst weglassen):
❌ Kein [branchentypisches Problem]
❌ Kein [weiteres Problem]
[Leerzeile]
✅ Stattdessen: [klares positives Gegenteil]
[Leerzeile]
📩 Niedrigschwelliger CTA ("Bewirb dich jetzt in unter 1 Minute!")
📍 ${'${region}'}`,

  kompakt: `STIL: KNACKIG / PROVOKANT — 50-90 Wörter

ZWINGENDER AUFBAU:
Zeile 1: Provokante Frage oder ungewöhnliches Statement + Emoji am Ende (🤔 / 😳 / 💡 / 🤯 — passend wählen)
[Leerzeile]
"3 Gründe warum [Stelle] bei [Firma] anders ist:"
[Leerzeile]
1️⃣ [Benefit, MAX 6 Wörter]
2️⃣ [Benefit, MAX 6 Wörter]
3️⃣ [Benefit, MAX 6 Wörter]
[Leerzeile]
👉 [3-Wort-CTA — z.B. "Link klicken. Bewerben. Fertig."]`,
};

export const LINK_PLACEHOLDER = '[Funnel-Link wird ergänzt]';

/* ═══════════════════ Neukundengewinnung (Lead-Gen) ═══════════════════ */
function buildBriefingNeukunden(job, kunde) {
  const nk = job.neukunden_daten || {};
  const vorteile = Array.isArray(nk.vorteile) ? nk.vorteile.filter(Boolean) : [];
  const branche = BRANCHE_LABEL[kunde?.branche] || kunde?.branche || '';
  return `BRIEFING (Neukundengewinnung):
- Firma: ${kunde?.firmenname || '-'}
- Branche: ${branche || '-'}
- Produkt / Dienstleistung: ${nk.produkt || '-'}
- Zielgruppe: ${nk.zielgruppe || '-'}
- Wofür Kunden gesucht werden: ${nk.kundenprofil || '-'}
- Vorteile des Produkts: ${vorteile.join(', ') || '-'}
- Unterschied zum Wettbewerb: ${nk.unterschied || '-'}
- Preisrahmen / Angebot: ${nk.preisrahmen || '-'}
- Einzugsgebiet: ${nk.einzugsgebiet || job.region || '-'}`;
}

const STYLE_SPEC_NEUKUNDEN = {
  emotional: `STIL: PROBLEM / LÖSUNG — 130-180 Wörter

ZWINGENDER AUFBAU:
Zeile 1: 🎯 (oder branchenpassendes Emoji) + STARKER Hook zum Schmerzpunkt der Zielgruppe
[Leerzeile]
2-3 Sätze: Beschreibe den konkreten Schmerz/Frust der Zielgruppe — Du-Ansprache, "Kennst du das?" / "Nervt dich…?" / "Endlich schluss mit…"
[Leerzeile]
"So löst [Produkt] dein Problem:"
[Leerzeile]
3-4 Zeilen mit ✅ und konkretem Vorteil/Ergebnis
[Leerzeile]
👉 CTA (Kaufinteresse, KEINE Bewerbung): "Jetzt kostenloses Angebot sichern" oder "Kostenlose Beratung anfragen"
📍 ${'${region}'}`,

  benefit: `STIL: NUTZEN-FOKUSSIERT — 120-160 Wörter

ZWINGENDER AUFBAU:
Zeile 1: 🚀 (oder branchenpassendes Emoji) + Prägnante Headline zum Angebot: "[Produkt] für [Zielgruppe]!"
[Leerzeile]
"Das bekommst du:"
[Leerzeile]
5-7 Benefit-Zeilen mit passenden Emojis + konkretem Nutzen:
💰 [Preis-Vorteil / Ersparnis]
⏰ [Zeit-Vorteil / schnelle Lieferung]
🏆 [Qualitäts-Vorteil]
🤝 [Service / Beratung]
[weitere passende Emojis: 🔧 🌱 🛡️ 📈 🎁 ⚡ etc.]
➕ u.v.m.
[Leerzeile]
2 optionale Kontrast-Zeilen:
❌ Kein [typisches Problem der Zielgruppe]
❌ Kein [weiteres Problem]
[Leerzeile]
✅ Stattdessen: [klares positives Ergebnis]
[Leerzeile]
📩 Niedrigschwelliger CTA: "Jetzt kostenlos anfragen" / "Kostenloses Angebot sichern"
📍 ${'${region}'}`,

  kompakt: `STIL: KURZ & NEUGIER-GAP — 50-90 Wörter

ZWINGENDER AUFBAU:
Zeile 1: Provokante Frage oder Neugier-Hook + Emoji am Ende (🤔 / 💡 / 🚀 / 🎯 — passend wählen)
[Leerzeile]
"3 Gründe, warum [Produkt/Firma] anders ist:"
[Leerzeile]
1️⃣ [Vorteil, MAX 6 Wörter]
2️⃣ [Vorteil, MAX 6 Wörter]
3️⃣ [Vorteil, MAX 6 Wörter]
[Leerzeile]
👉 CTA (Kauf-Intent): "Jetzt kostenlos anfragen" / "Angebot sichern"`,
};

function buildPrompt(job, kunde, style, funnelUrl, spruchKontext, stimmenText) {
  // Weiche: für Neukundengewinnung eigenen Prompt-Pfad mit Kauf-CTA.
  if (job?.projekttyp === 'neukundengewinnung') {
    return buildPromptNeukunden(job, kunde, style, funnelUrl);
  }
  const ort = cleanOrt(job.region) || 'Region';
  const stelle = stelleDisplay(job.stelle);
  const firma = kunde?.firmenname || 'das Unternehmen';

  // Template-Platzhalter im STYLE_SPEC durch reale Werte ersetzen
  const spec = STYLE_SPEC[style]
    .replaceAll('${region}', ort)   // alte Variable mappt auf cleaned ort
    .replaceAll('${ort}', ort)
    .replaceAll('${stelle}', stelle)
    .replaceAll('${firma}', firma);

  const linkBlock = funnelUrl
    ? `BEWERBUNGS-LINK: ${funnelUrl}
Diesen Link MUSS in der CTA-Zeile am Ende exakt so vorkommen (z.B. "👉 Jetzt bewerben: ${funnelUrl}").`
    : `BEWERBUNGS-LINK: noch kein Funnel-Link verfügbar.
In der CTA-Zeile am Ende verwende DIESEN Platzhalter EXAKT (wird später automatisch ersetzt):
${LINK_PLACEHOLDER}
Beispiel: "👉 Jetzt bewerben: ${LINK_PLACEHOLDER}"`;

  return buildFinalPrompt({ briefing: buildBriefing(job, kunde), linkBlock, spec, kunde, spruchKontext, stimmenText });
}

function buildFinalPrompt({ briefing, linkBlock, spec, kunde, spruchKontext, stimmenText }) {
  const konsistenzBlock = spruchKontext?.trim()
    ? `\nKONSISTENZ ZUM CREATIVE (sehr wichtig): Für dieses Projekt gibt es bereits diese finale(n) Bild-Sprüche/Hooks:\n${spruchKontext.trim()}\nÜberschriften UND Fließtext müssen dieselbe Botschaft/denselben Wechsel-Schmerz weiterführen — kein neues Thema aufmachen.\n`
    : '';
  // B5: freigegebene Mitarbeiterstimmen — wörtlich verwendbar, nichts erfinden.
  const stimmenBlock = stimmenText?.trim()
    ? `\nFREIGEGEBENE MITARBEITERSTIMMEN (echt, freigegeben): \n${stimmenText.trim()}\nWenn du eine Stimme als Social Proof einbaust, zitiere sie WÖRTLICH mit Name/Rolle — erfinde NIE ein Zitat oder eine Person. Ohne passende Stimme höchstens den Freitext „Warum Mitarbeiter gerne hier arbeiten" sinngemäß, aber ohne erfundene Namensnennung.\n`
    : '';
  return `${briefing}

${linkBlock}
${konsistenzBlock}${stimmenBlock}
AUFGABE
Schreibe EINE deutsche Recruiting-Ad (Meta). Sie muss beim Scrollen sofort catchen — standalone (auch ohne Bild verständlich), visuell strukturiert mit Emojis und Zeilenumbrüchen. KEIN Fließtext!

ZIELGRUPPE & HOOK (Schmerz-first)
- Zielgruppe: ANGESTELLTE, latent wechselwillige Fachkräfte — KEINE Arbeitssuchenden. Der Text darf implizit ansprechen, dass man sich "nur mal umschaut".
- Die ERSTEN 1–2 Zeilen (vor dem "Mehr dazu"-Umbruch bei Meta) entscheiden: Steig über einen KONKRETEN Wechsel-Schmerz ein (Montage/Pendeln, veraltete Technik/Langeweile, anonyme Führung/fehlende Wertschätzung, Chaos/schlechte Vorbereitung, Kontrolle statt Vertrauen, Gehalt, geopferter Feierabend) — nicht mit einer Zustandsbeschreibung.
- Danach der Payoff aus den ECHTEN Stellendaten oben (Benefits, Besonderheiten, Region) — konkret, kein Corporate-Filler.

${spec}

GLOBALE REGELN
- Du-Ansprache, locker, auf Augenhöhe — KEIN "Wir suchen dich"-Klischee, KEIN "Bewerben Sie sich" / "Sehr geehrte Damen und Herren", KEIN HR-Sprech ("spannende Aufgaben", "dynamisches Team")
- Emojis MÜSSEN passen — zur Branche (${kunde?.branche || 'allgemein'}) und zum jeweiligen Benefit. Nicht random.
- Benefits konkret benennen mit Zahlen wenn möglich (z.B. "30 Tage Urlaub" statt "viel Urlaub", "Bis 4.500 €" statt "gutes Gehalt")
- Echte Zeilenumbrüche zwischen den Sektionen (im JSON als \\n) — KEINE Bullet-Strings in einer Zeile
- Referenz-Vorbilder im Stil: Performance Recruiting, Terbeek, Schilling — kurze visuelle Häppchen, jede Zeile ein Wert
- Stellenbezeichnung IMMER mit "(m/w/d)" am Ende — z.B. "Fahrzeugaufbereiter (m/w/d)", "Pflegefachkraft (m/w/d)". Niemals ohne.
- Standort: NUR den Ort nennen (z.B. "📍 Essen"), KEINEN Umkreis / Radius / "+30km" / "(Umkreis 50km)".
- Curiosity Gap wahren: Nenne NIEMALS "Social Media", "Instagram" oder "Facebook" als Lösungsweg — sprich stattdessen von "einem komplett anderen Weg".
- Nenne KEINE Jobbörsen-Namen (Indeed, StepStone o. Ä.) — nur "Jobbörsen" / "Stellenportale" (§6 UWG).

${SPRUCH_VERBOTE}

ÜBERSCHRIFTEN (Meta-Headline-Feld)
- Zusätzlich zum Fließtext: 3–5 Überschriften, je max. ~40 Zeichen (wird sonst abgeschnitten).
- Gleiche Schmerz-first-Mechanik wie im Text, ABER normale Groß-/Kleinschreibung (KEINE Versalien-Pflicht — es ist das Meta-Headline-Feld).
- Beispiele (Mechanik übertragen, nicht kopieren): "Feierabend wieder zu Hause" · "Dein Können, endlich bezahlt" · "Bewerben ohne Lebenslauf".

FORMAT
Antworte NUR mit JSON, keine Markdown-Backticks:
{ "text": "<dein fertiger Ad-Text mit echten Zeilenumbrüchen als \\n>", "ueberschriften": ["Überschrift 1", "Überschrift 2", "Überschrift 3"] }`;
}

// Neukunden-Ad-Copy: gleicher AUFGABE-Rahmen, aber mit Lead-Gen-Regeln.
function buildPromptNeukunden(job, kunde, style, funnelUrl) {
  const nk = job.neukunden_daten || {};
  const ort = cleanOrt(nk.einzugsgebiet || job.region || '') || 'Region';
  const produkt = nk.produkt || 'Produkt';
  const spec = STYLE_SPEC_NEUKUNDEN[style]
    ?.replaceAll('${region}', ort)
    ?.replaceAll('${produkt}', produkt);
  if (!spec) throw new Error(`Neukunden-Prompt: unbekannter Stil ${style}`);

  const linkBlock = funnelUrl
    ? `ANFRAGE-LINK: ${funnelUrl}
Diesen Link MUSS in der CTA-Zeile am Ende exakt so vorkommen (z. B. "👉 Jetzt Angebot sichern: ${funnelUrl}").`
    : `ANFRAGE-LINK: noch nicht verfügbar.
In der CTA-Zeile den Platzhalter EXAKT verwenden: ${LINK_PLACEHOLDER}`;

  return `${buildBriefingNeukunden(job, kunde)}

${linkBlock}

AUFGABE
Schreibe EINE deutsche Social-Media-Lead-Gen-Ad für Facebook und Instagram, die BEWUSSTE KAUFINTERESSENTEN anspricht (KEINE Bewerber). CTA immer auf Anfrage/Angebot gerichtet — NICHT auf Bewerbung. Standalone verständlich, visuell mit Emojis und Zeilenumbrüchen. KEIN Fließtext!

${spec}

GLOBALE REGELN
- Du-Ansprache, locker, auf Augenhöhe — KEIN „Sehr geehrte Damen und Herren", KEIN „Bewerben Sie sich"
- Emojis passend zur Branche (${kunde?.branche || 'allgemein'}) und Zielgruppe. Nicht random.
- Konkrete Zahlen/Vorteile wenn möglich (z. B. „bis 40% Ersparnis" statt „günstig")
- Echte Zeilenumbrüche zwischen den Sektionen (im JSON als \\n)
- Standort: NUR den Ort/das Gebiet nennen, KEINE Umkreisangabe.
- KEINE „(m/w/d)"-Notation — das hier ist keine Stellenanzeige.

ÜBERSCHRIFTEN (Meta-Headline-Feld)
- Zusätzlich zum Fließtext: 3–5 Überschriften, je max. ~40 Zeichen, normale Groß-/Kleinschreibung, Nutzen/Anlass-fokussiert (kein Corporate-Filler).

FORMAT
Antworte NUR mit JSON, keine Markdown-Backticks:
{ "text": "<dein fertiger Ad-Text mit echten Zeilenumbrüchen als \\n>", "ueberschriften": ["Überschrift 1", "Überschrift 2", "Überschrift 3"] }`;
}

/* ───────────────────── Headlines / Überschriften ─────────────────────
   5 starke Recruiting-Headlines pro Kampagne, jede mit passendem Emoji
   davor. Werden im Meta-Ads-Composer als Headline-Set verwendet
   (Multi-Variant-Test) bzw. in unseren eigenen Funnel-/Anzeigen-Texten.  */

export async function generateHeadlines({ job, kunde }) {
  const stelle = job?.stelle || 'Mitarbeiter:in';
  const branche = BRANCHE_LABEL[kunde?.branche] || kunde?.branche || '';
  const region = cleanOrt(job?.region) || '';
  const benefits = Array.isArray(job?.benefits) ? job.benefits.filter(Boolean).slice(0, 5) : [];

  const prompt = `Du bist Copywriter für High-Performance Recruiting-Ads (Meta/Instagram). Schlage 5 unterschiedliche deutsche HEADLINES (Überschriften) für die Stelle "${stelle}"${branche ? ` (${branche})` : ''}${region ? `, ${region}` : ''}${benefits.length ? `, Benefits: ${benefits.join(', ')}` : ''} vor.

ANFORDERUNGEN an JEDE Headline:
- Max. 40 Zeichen (Meta-Anzeige-Limit) — wirklich kurz halten
- Beginnt mit einem PASSENDEN Emoji (ein einzelnes, kein Set), das zur Stelle/Branche/Aussage passt
- Sprich Kandidaten direkt an (Du-Form okay) oder mache eine starke Aussage
- KEIN "Wir suchen dich"-Klischee, KEIN reines Stellentitel-Wiederholen
- Verschiedene Hooks/Tonalitäten — Curiosity, Benefit, Frage, Pain Point, Anerkennung

Beispiele (zur Inspiration, nicht 1:1 kopieren):
- "🔧 Endlich Werkzeug das was kann"
- "💰 Mehr als 3.500€ — verdient."
- "🚀 Karriere ohne BWL-Floskeln"
- "❤️ Pflege, die nicht ausbrennt"
- "📍 5 Min von dir — Wechsel?"

Liefere genau 5 Headlines, JEDE mit einem unterschiedlichen Emoji am Anfang. Verschiedene Emojis je nach Tonalität: ein Werkzeug-Emoji wenn handwerklich, ❤️ für Pflege, 💰 für Gehalt, ⏰ für Zeit, 🚀 für Karriere, 📍 für Standort, 🔥 für „hot job", ✋ für Stop-Scroll, 🎯 für treffsicher, usw.

Antworte NUR mit JSON, keine Markdown-Backticks:

{ "headlines": ["Headline 1 mit Emoji", "Headline 2 mit Emoji", "Headline 3 mit Emoji", "Headline 4 mit Emoji", "Headline 5 mit Emoji"] }`;

  const data = await callClaudeWithRetry({
    model: CLAUDE_MODEL,
    max_tokens: 700,
    messages: [{ role: 'user', content: prompt }],
  });
  const parsed = parseJsonContent(data);
  return Array.isArray(parsed.headlines) ? parsed.headlines.slice(0, 5) : [];
}

// Pflicht-Korrekturlauf für Ad-Copy: Rechtschreibung, Grammatik, Kongruenz
// (Genus/Kasus), korrekte Fachbegriffe ("Rollladen") + Schreibweise gemäß Stammdaten.
// Korrigiert Text + Überschriften in place (Struktur/Emojis/Umbrüche/Link bleiben),
// verwirft kaputte Überschriften. Fällt bei Fehler auf das Original zurück.
async function korrigiereAdCopy({ text, ueberschriften, job }) {
  if (!text && !(ueberschriften || []).length) return { text, ueberschriften };
  const stammdaten = [
    job?.stelle ? `Stelle: "${job.stelle}"` : '',
    job?.region ? `Region: "${job.region}"` : '',
    Array.isArray(job?.benefits) && job.benefits.length ? `Benefits: ${job.benefits.filter(Boolean).join(', ')}` : '',
  ].filter(Boolean).join(' · ');

  const prompt = `Du bist ein strenger deutscher Lektor für Recruiting-Ads. Korrigiere den folgenden Anzeigen-Text und die Überschriften.

STAMMDATEN (maßgebliche Schreibweise): ${stammdaten || '—'}

PRÜFE & KORRIGIERE:
- Rechtschreibung & Tippfehler
- Grammatik & Kongruenz (Genus/Kasus/Numerus — z. B. "jeden Leitung" ist FALSCH)
- korrekte Fachbegriffe (z. B. "Rollladen"/"Rollläden" mit drei L)
- Schreibweise von Eigennamen/Begriffen gemäß Stammdaten

WICHTIG:
- NUR sprachlich korrigieren. Struktur, Emojis, Zeilenumbrüche (\\n), Links/Platzhalter, Tonalität und Aussage UNVERÄNDERT lassen.
- Überschriften: sprachlich korrigieren; eine inhaltlich kaputte Überschrift weglassen.

TEXT:
"""
${text}
"""

ÜBERSCHRIFTEN: ${JSON.stringify(ueberschriften || [])}

Antworte NUR mit JSON, keine Markdown-Backticks:
{ "text": "<korrigierter Text mit \\n>", "ueberschriften": ["..."] }`;

  try {
    const data = await callClaudeWithRetry({ model: CLAUDE_MODEL, max_tokens: 1800, messages: [{ role: 'user', content: prompt }] });
    const parsed = parseJsonContent(data);
    const korrText = String(parsed?.text || '').trim();
    const korrUeber = Array.isArray(parsed?.ueberschriften)
      ? parsed.ueberschriften.map(u => String(u || '').trim()).filter(Boolean).slice(0, 5)
      : ueberschriften;
    return { text: korrText || text, ueberschriften: korrUeber.length ? korrUeber : ueberschriften };
  } catch (e) {
    return { text, ueberschriften }; // Lektor ausgefallen → Original durchreichen
  }
}

// Generiert einen Werbetext zu einem Style. Wirft bei Claude-Fehler.
export async function generateAdCopy({ job, kunde, style, funnelUrl, spruchKontext }) {
  if (!isValidStyle(style)) throw new Error(`Unbekannter Stil: ${style}`);
  const stimmenText = await freigegebeneStimmenText(kunde?.id).catch(() => '');
  const data = await callClaudeWithRetry({
    model: CLAUDE_MODEL,
    max_tokens: 1800, // mehr Puffer wegen Emojis + Überschriften-Array
    messages: [{ role: 'user', content: buildPrompt(job, kunde, style, funnelUrl, spruchKontext, stimmenText) }],
  });
  const parsed = parseJsonContent(data);
  let text = (parsed.text || '').trim();
  if (!text) throw new Error('Claude lieferte leeren Text.');
  let ueberschriften = Array.isArray(parsed.ueberschriften)
    ? parsed.ueberschriften.map(u => String(u || '').trim()).filter(Boolean).slice(0, 5)
    : [];

  // Pflicht-Korrekturlauf (Rechtschreibung/Grammatik/Kongruenz) vor dem Ausliefern.
  ({ text, ueberschriften } = await korrigiereAdCopy({ text, ueberschriften, job }));

  // Sicherheitsnetz: falls der Link nach der Korrektur fehlt/verändert wurde.
  text = ensureLinkInText(text, funnelUrl);
  return { stil: style, text, ueberschriften };
}

// CTA-Zeile, falls weder Platzhalter noch URL im Text steht — je Sprache.
const CTA_JE_SPRACHE = { de: '👉 Jetzt bewerben:', pl: '👉 Aplikuj teraz:' };

// Stellt sicher, dass der Funnel-Link (oder Platzhalter) im Text steht. Idempotent.
// sprache steuert nur die angehängte CTA-Zeile.
export function ensureLinkInText(text, funnelUrl, sprache = 'de') {
  if (!text) return text;
  const target = funnelUrl || LINK_PLACEHOLDER;
  // Bereits drin?
  if (text.includes(target)) return text;
  // Platzhalter vorhanden aber falsch → ersetzen
  if (text.includes(LINK_PLACEHOLDER) && funnelUrl) {
    return text.replace(LINK_PLACEHOLDER, funnelUrl);
  }
  // Alte URL im Text? → ersetzen (greift wenn vorher anderer Funnel-Link)
  const urlMatch = text.match(/https?:\/\/\S+/);
  if (urlMatch && funnelUrl) {
    return text.replace(urlMatch[0], funnelUrl);
  }
  // Sonst: am Ende anhängen
  return text.trimEnd() + `\n\n${CTA_JE_SPRACHE[sprache] || CTA_JE_SPRACHE.de} ${target}`;
}

// Link einer Sprachfassung setzen: eigener Funnel-Link der Sprache, sonst Platzhalter.
// Ein fremdsprachiger Funnel-Link (z. B. der DE-Link in einer PL-Copy) fliegt raus.
export function linkFuerSprache(text, eigeneUrl, fremdeUrls = [], sprache = 'de') {
  if (!text) return text;
  let t = text;
  for (const u of fremdeUrls.filter(Boolean)) {
    if (u !== eigeneUrl) t = t.split(u).join(eigeneUrl || LINK_PLACEHOLDER);
  }
  return eigeneUrl ? ensureLinkInText(t, eigeneUrl, sprache) : t;
}

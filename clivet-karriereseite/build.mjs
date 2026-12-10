// Baut die Clivet-Karriereseite aus src/index.html.
// Aufruf: node build.mjs
//   dist/live/  → Bewerbungen gehen an den echten Clivet-Job (Sheet-Sync + Mail an Clivet!)
//   dist/test/  → Bewerbungen gehen an "Testbetrieb Wirth (TEST)", markiert mit test:true, noindex
// Online (Dienst "karriere" in docker-compose.yml): live → https://karriere.talent-one.de/clivet/
//                                                  test → https://karriere.talent-one.de/clivet-test/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const P = (...p) => path.join(ROOT, ...p);
const API = 'https://inside.talent-one.de/api/webhooks/ingest';
const UPLOAD = 'https://inside.talent-one.de/api/webhooks/upload';
const ZIELE = {
  live: { jobId: '8489dc4f-71e1-41ab-bdfa-86ad8b84a51d', test: false, robots: 'index,follow', url: 'https://karriere.talent-one.de/clivet/' },  // Clivet GmbH
  test: { jobId: '795fe78a-1cbb-4db1-ba8a-c37a3cc063d7', test: true, robots: 'noindex,nofollow', url: 'https://karriere.talent-one.de/clivet-test/' }, // Testbetrieb Wirth (TEST)
};

// Stellen wie im bisherigen onepage-Funnel (Wert = Antwort "Position", landet so in Sheet-Spalte A).
// Beschreibungen übernommen von clivet-karriereseite.onepage.me (Stand 10.12.2026); bei den DX-Stellen
// stand dort in den Aufgaben versehentlich "Kaltwassersysteme" (Kopierfehler) → hier auf DX korrigiert.
const A_VERTRIEB = sys => [
  ['Neukundengewinnung & Marktausbau', `Du baust eigenständig neue Kundenbeziehungen im Bereich ${sys} auf – von der ersten Ansprache bis zum Projektstart.`],
  ['Vertriebsprozess von A bis Z', 'Du betreust den kompletten Vertriebszyklus – vom Erstkontakt über die Planung bis zum Vertragsabschluss.'],
  ['Technische Beratung & Lösungsfindung', 'Du unterstützt Projektpartner bei der Auswahl passender Systeme, bei Technikfragen und der wirtschaftlichen Optimierung.'],
  ['Bestandskundenpflege & Cross-Selling', 'Du betreust bestehende Kunden aktiv und förderst gezielt den Verkauf weiterer Produktbereiche.'],
  ['Repräsentation & Branchennetzwerk', 'Du vertrittst Clivet bei Branchentreffen und Fachveranstaltungen – und baust dir ein starkes Netzwerk auf.'],
];
const P_ASM_APPLIED = [
  ['Vertriebserfahrung in der Kälte- und Klimatechnik', 'insbesondere mit Kaltwassersystemen (Planung, Beratung, Verkauf)'],
  ['Technische Qualifikation', 'abgeschlossene Berufsausbildung mit technischer Ausrichtung'],
  ['Kundenfokus & Kommunikation', 'hohe Kundenorientierung, Beratungskompetenz und Verhandlungssicherheit'],
  ['Strukturierte, selbstständige Arbeitsweise', 'mit Eigenverantwortung und Engagement im Außendienst'],
  ['Reisebereitschaft & Netzwerkmentalität', 'regelmäßige Termine bei Kunden, Partnern und Branchentreffen'],
];
const STELLEN = [
  { titel: 'Area Sales Manager Applied', ort: 'Süd-West', bereich: 'Vertrieb Außendienst', system: 'applied', wert: 'Area Sales Manager Applied - Süd-West', slug: 'area-sales-manager-applied-sued-west',
    intro: 'Für den Bereich Applied – Kaltwassersysteme für Gewerbe und Industrie – suchen wir in der Region Süd-West einen Vertriebsmitarbeiter im Außendienst (m/w/d).',
    aufgaben: A_VERTRIEB('Kaltwassersysteme'), profil: P_ASM_APPLIED },
  { titel: 'Area Sales Manager Applied', ort: 'Berlin', bereich: 'Vertrieb Außendienst', system: 'applied', wert: 'Area Sales Manager Applied - Berlin', slug: 'area-sales-manager-applied-berlin',
    intro: 'Für den Bereich Applied – Kaltwassersysteme für Gewerbe und Industrie – suchen wir im Raum Berlin einen Vertriebsmitarbeiter im Außendienst (m/w/d).',
    aufgaben: A_VERTRIEB('Kaltwassersysteme'), profil: P_ASM_APPLIED },
  { titel: 'Area Sales Manager DX', ort: 'Deutschland Mitte / Süd', bereich: 'Vertrieb Außendienst', system: 'dx', wert: 'Area Sales Manager DX - Deutschland Mitte / Süd', slug: 'area-sales-manager-dx',
    intro: 'Für den Bereich Sales DX – Direktverdampfungssysteme (Split-Geräte und VRF-Systeme) im Wohnungsbau, Gewerbe und Industrie – suchen wir in Deutschland Mitte / Süd zum nächstmöglichen Termin einen Vertriebsmitarbeiter im Außendienst (m/w/d).',
    aufgaben: A_VERTRIEB('DX-Systeme (Split und VRF)'),
    profil: [
      ['Vertriebserfahrung', 'im Vertrieb von DX-Direktverdampfungssystemen (Split- und VRF-Systeme)'],
      ['Technische Qualifikation', 'abgeschlossene Berufsausbildung mit technischer Ausrichtung'],
      ['Kundenfokus & Kommunikation', 'hohe Kundenorientierung, Beratungskompetenz und Verhandlungssicherheit'],
      ['Strukturierte, selbstständige Arbeitsweise', 'mit Eigenverantwortung und Engagement im Außendienst'],
      ['Reisebereitschaft & Netzwerkmentalität', 'regelmäßige Termine bei Kunden, Partnern und Branchentreffen'],
    ] },
  { titel: 'Pre Sales DX', ort: 'Norderstedt, Nordhorn oder Heusenstamm', bereich: 'Technischer Vertrieb', system: 'dx', wert: 'Pre Sales DX - Norderstedt, Nordhorn oder Heusenstamm', slug: 'pre-sales-dx',
    intro: 'Für den Bereich DX – Direktverdampfungssysteme (Split-Geräte und VRF-Systeme) – suchen wir an einem unserer Standorte Norderstedt, Nordhorn oder Heusenstamm Verstärkung im Pre Sales (m/w/d).',
    aufgaben: A_VERTRIEB('DX-Systeme (Split und VRF)'),
    profil: [
      ['Vertriebserfahrung', 'nachgewiesene Praxis im Vertrieb von DX-Direktverdampfungssystemen (Split- und VRF-Systeme)'],
      ['Technische Qualifikation', 'abgeschlossene Berufsausbildung mit technischer Ausrichtung'],
      ['Branchenkenntnisse', 'fachliches Know-how und Grundkenntnisse der branchenspezifischen technischen Normen'],
      ['Kundenfokus & Kommunikation', 'hohe Kundenorientierung, Engagement und kommunikative Fähigkeiten'],
      ['Arbeitsweise', 'selbstständig, strukturiert und mit Reisebereitschaft'],
    ] },
  { titel: 'After Sales Support Applied', ort: 'Norderstedt', bereich: 'Service & Support', system: 'applied', wert: 'After Sales Support Applied - Norderstedt', slug: 'after-sales-support-applied',
    intro: 'Für unseren technischen Service im Bereich Applied – Kaltwassersysteme – suchen wir in Norderstedt Verstärkung im After Sales Support (m/w/d).',
    aufgaben: [
      ['Technischer Service & Kundenbetreuung', 'Du analysierst und behebst Probleme telefonisch oder vor Ort, erstellst Ersatzteil-, Wartungs- und Serviceangebote und führst Inbetriebnahmen direkt beim Kunden durch.'],
      ['Ersatzteilmanagement & technische Beratung', 'Du bestellst notwendige Ersatzteile, dokumentierst alle relevanten Vorgänge und gibst kompetente Auskünfte zu Funktion und Technik unserer Produkte.'],
      ['Servicekoordination & Kundenberatung', 'Du koordinierst und entwickelst Schulungen weiter, betreust Servicepartner, erstellst Servicedokumente und klärst technische sowie kaufmännische Anfragen telefonisch mit Kunden.'],
      ['Technische Klärung & Außendienst-Support', 'Du klärst technische Details mit Werken und Lieferanten, unterstützt Inbetriebnahmen telefonisch und vor Ort und begleitest den Außendienst.'],
      ['Technischer Support & Schulungen', 'Du erarbeitest technische Unterlagen, klärst Fehlermeldungen und Anlagenprobleme mit dem Werk in Italien und führst technische Schulungen für Kunden im Schulungszentrum oder vor Ort durch.'],
    ],
    profil: [
      ['Technische Qualifikation', 'z. B. Kälteanlagenbauermeister, staatlich geprüfter Techniker oder technisches Studium'],
      ['Erfahrung im Service und in der Klimatechnik', 'nachgewiesene Praxis im technischen Kundendienst und in der Heizungs-/Kältetechnik'],
      ['Kundenorientierung', 'Erfahrung im Umgang mit Kunden und serviceorientiertes Arbeiten'],
      ['Fachliches Know-how', 'Produkt- und Marktkenntnisse, Grundverständnis technischer Normen und gute EDV-Kenntnisse'],
      ['Englischkenntnisse', 'für die Kommunikation mit internationalen Partnern'],
    ] },
];
const FRAGEN = [
  { id: 'position', label: 'Position', frage: 'Für welche Stelle interessierst du dich?', unter: 'Wähle die Stelle, die am besten zu dir passt.',
    optionen: [...STELLEN.map(s => ({ wert: s.wert })), { wert: 'Initiativbewerbung', zusatz: 'Ich bin offen für andere Aufgaben' }] },
  // KO-Frage: Wer die Systeme seiner Stelle nicht kennt, ist raus (Wunsch Clivet).
  // Fragetext und Optionen hängen von der gewählten Stelle ab (system applied|dx, Initiativ = beide).
  // ko:true wird mitgeschickt → Bewerbung im Tool als KO markiert (ko_kriterium).
  { id: 'branche', label: 'Branchenerfahrung (Applied/DX)', varianten: {
    applied: { frage: 'Hast du Erfahrung mit Applied-Systemen?', unter: 'Applied = Kaltwassersysteme.',
      optionen: [{ wert: 'Ja, ich habe Erfahrung mit Kaltwassersystemen (Applied)' }, { wert: 'Nein, mit Kaltwassersystemen habe ich keine Erfahrung', ko: true }] },
    dx: { frage: 'Hast du Erfahrung mit DX-Systemen?', unter: 'DX = Split-Klimaanlagen.',
      optionen: [{ wert: 'Ja, ich habe Erfahrung mit Split-Klimaanlagen (DX)' }, { wert: 'Nein, mit Split-Klimaanlagen habe ich keine Erfahrung', ko: true }] },
    beide: { frage: 'Mit welchen Systemen hast du Erfahrung?', unter: 'Applied = Kaltwassersysteme, DX = Split-Klimaanlagen.',
      optionen: [{ wert: 'Kaltwassersysteme (Applied)' }, { wert: 'Split-Klimaanlagen (DX)' }, { wert: 'Mit beiden' }, { wert: 'Mit keinem von beiden', ko: true }] },
  } },
  { id: 'erfahrung', label: 'Erfahrung', frage: 'Wie viel Berufserfahrung bringst du mit?', unter: 'In Vertrieb, Technik oder einem verwandten Bereich.',
    optionen: ['Weniger als 2 Jahre', '2-4 Jahre', '5 Jahre oder mehr'] },
  { id: 'qualifikation', label: 'Qualifikation', frage: 'Was ist deine höchste Qualifikation?',
    optionen: ['Techniker oder Meister im Bereich Klima-/Kältetechnik', 'Technisches Studium (z. B. Versorgungstechnik, Maschinenbau)',
      'Abgeschlossene technische Berufsausbildung', 'Andere relevante Qualifikation mit technischer Ausrichtung'] },
  { id: 'start', label: 'Startzeitpunkt', frage: 'Wann könntest du starten?',
    optionen: ['So bald wie möglich', 'In 1–3 Monaten', 'In mehr als 3 Monaten'] },
];

const ic = (pfad, sw = 2) => `<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pfad}</svg>`;
const VORTEILE = [
  ['Unbefristeter Vertrag', 'Nach der gesetzlichen Probezeit – für echte Sicherheit.', '<path d="M8 4h12l6 6v18H8z"/><path d="M20 4v6h6M12 18l3 3 6-6"/>'],
  ['Top-Vergütung', 'Übertarifliches Gehalt, das deine Leistung widerspiegelt.', '<circle cx="16" cy="16" r="12"/><path d="M20 11.5c-1-1-2.4-1.5-4-1.5-3 0-4.5 1.5-4.5 3.2 0 4 9 2 9 6.2 0 1.8-1.7 3.1-4.5 3.1-1.7 0-3.3-.6-4.3-1.7M16 7v3M16 22.5v2.5"/>'],
  ['Dienstwagen', 'Auch zur privaten Nutzung – je nach Position.', '<path d="M5 20l2-7a3 3 0 0 1 3-2h12a3 3 0 0 1 3 2l2 7v5H5z"/><circle cx="10" cy="24" r="2"/><circle cx="22" cy="24" r="2"/><path d="M5 18h22"/>'],
  ['30 Tage Urlaub', 'Zeit zum Abschalten und für das, was dir wichtig ist.', '<rect x="4" y="6" width="24" height="22" rx="3"/><path d="M4 12h24M10 3v6M22 3v6M11 19l3 3 6-6"/>'],
  ['Onboarding in Italien', 'Lerne unser Headquarter und die Menschen dahinter kennen.', '<path d="M4 26h24M7 26V12l9-6 9 6v14"/><path d="M13 26v-7h6v7"/>'],
  ['Laptop & Smartphone', 'Moderne Ausstattung vom ersten Tag an.', '<rect x="5" y="7" width="22" height="14" rx="2"/><path d="M2 25h28"/>'],
  ['Weiterbildung', 'Regelmäßige Schulungen und echte Entwicklungsmöglichkeiten.', '<path d="M2 12l14-7 14 7-14 7z"/><path d="M8 15v6c0 2 4 4 8 4s8-2 8-4v-6"/>'],
  ['Flache Hierarchien', 'Kurze Entscheidungswege und offene Kommunikation.', '<circle cx="8" cy="16" r="3"/><circle cx="24" cy="16" r="3"/><circle cx="16" cy="16" r="3"/><path d="M2 26c0-3 3-5 6-5s6 2 6 5M18 26c0-3 3-5 6-5s6 2 6 5"/>'],
  ['Gestaltungsspielraum', 'Eigenverantwortung und Raum für eigene Ideen und Projekte.', '<path d="M16 3a9 9 0 0 0-5 16.5V23h10v-3.5A9 9 0 0 0 16 3z"/><path d="M12 27h8"/>'],
].map(([t, p, d]) => `<div class="vorteil">${ic(d)}<div><h3>${t}</h3><p>${p}</p></div></div>`).join('');

const GRUND_ICONS = {
  I_TEAM: ic('<circle cx="11" cy="11" r="4"/><circle cx="22" cy="12" r="3"/><path d="M3 26c0-4.5 3.5-7.5 8-7.5s8 3 8 7.5M19 19.5c4 0 7.5 2 7.5 6"/>'),
  I_BLATT: ic('<path d="M6 26C6 13 13 6 27 5c0 14-7 21-19 21"/><path d="M6 26c4-6 9-10 15-13"/>'),
  I_IDEE: ic('<path d="M16 3a9 9 0 0 0-5 16.5V23h10v-3.5A9 9 0 0 0 16 3z"/><path d="M12 27h8"/>'),
  I_WELT: ic('<circle cx="16" cy="16" r="12"/><path d="M4 16h24M16 4c4 4 5 8 5 12s-1 8-5 12c-4-4-5-8-5-12s1-8 5-12z"/>'),
  I_PRODUKT: ic('<rect x="4" y="8" width="24" height="16" rx="3"/><circle cx="12" cy="16" r="4"/><path d="M12 12v8M8 16h8M20 12h5M20 16h5M20 20h5"/>'),
};
const PFEIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" d="M4 12h15M13 5l7 7-7 7"/></svg>';
const HAKEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

const logoSvg = fs.readFileSync(P('src', 'img', 'logo-white.svg'), 'utf8').replace(/fill="white"/g, 'fill="currentColor"').replace(/<\?xml[^>]*>/, '');
// nur das Wurzel-<svg> anfassen (innere clipPath-Rects brauchen ihre Maße)
const logo = cls => logoSvg.replace(/<svg[^>]*>/, m => m.replace(/ (width|height)="[^"]*"/g, '').replace('<svg', `<svg class="logo ${cls}" role="img" aria-label="Clivet"`));

const BAND_FOTOS = [['4768', 'Techniker an einer Anlage'], ['0600', 'Schulung im Showroom'], ['5113', 'Kollege im Technikraum', true], ['4819', 'Zwei Kollegen planen ein Projekt'],
  ['5054', 'Kollege am Arbeitsplatz'], ['5423', 'Kollege im Technikraum', true], ['5368', 'Kollege im Showroom', true], ['5105', 'Kollege im Showroom', true]];
const band = BAND_FOTOS.map(([id, alt, hoch]) => `<img src="img/${id}.jpg" alt="${alt}" loading="lazy"${hoch ? ' class="hoch"' : ''}>`).join('');

const tpl = fs.readFileSync(P('src', 'index.html'), 'utf8');
const json = v => JSON.stringify(v).replace(/</g, '\\u003c');

for (const [name, z] of Object.entries(ZIELE)) {
  const werte = {
    ROBOTS: z.robots, URL: z.url, LOGO: logo(''), LOGO_KLEIN: logo(''), PFEIL, HAKEN, VORTEILE, BAND: band + band.replace(/alt="[^"]*"/g, 'alt="" aria-hidden="true"'),
    STELLEN: json(STELLEN), FRAGEN: json(FRAGEN), ...GRUND_ICONS,
    KONFIG: json({ endpoint: `${API}?job_id=${z.jobId}`, upload: `${UPLOAD}?job_id=${z.jobId}`, test: z.test, eventEndpoint: null }),
  };
  const html = tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => { if (!(k in werte)) throw new Error(`Platzhalter {{${k}}} fehlt`); return werte[k]; });
  const out = P('dist', name);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'img'), { recursive: true });
  fs.writeFileSync(path.join(out, 'index.html'), html);
  for (const f of fs.readdirSync(P('src', 'img'))) if (f.endsWith('.jpg')) fs.copyFileSync(P('src', 'img', f), path.join(out, 'img', f));
  console.log(`✓ dist/${name}/index.html → Job ${z.jobId}${z.test ? ' (TEST)' : ''}`);
}

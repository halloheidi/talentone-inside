// Dublettenprüfung für KUNDEN (nicht Bewerber, siehe dubletten.js): Gibt es zu den
// Daten eines Angebots schon einen Kunden? Reine Funktionen, keine DB.
//
//   sicher   → bestehenden Kunden nehmen
//   unsicher → neuen Kunden anlegen und als „mögliches Duplikat von …" markieren
//   null     → kein Treffer

// Sagen nichts über die Firma aus: Freemailer, eigene Domains, reservierte Testdomains.
const NEUTRALE_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'gmx.de', 'gmx.net', 'gmx.at', 'gmx.ch', 'web.de', 'email.de', 'mail.de',
  't-online.de', 'magenta.de', 'freenet.de', 'arcor.de', 'aol.com', 'aol.de', 'online.de', 'posteo.de',
  'mailbox.org', 'outlook.de', 'outlook.com', 'hotmail.de', 'hotmail.com', 'live.de', 'live.com', 'msn.com',
  'yahoo.de', 'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com',
  'vodafone.de', 'kabelmail.de', 'unitybox.de', '1und1.de', 'versanet.de', 'ewetel.net', 'osnanet.de', 'netcologne.de',
  'nowagwirth.de', 'talent-one.de', 'example.invalid', 'example.com', 'example.de',
]);

// Als Wort überall im Namen entfernbar.
const RECHTSFORM = new Set(['gmbh', 'mbh', 'ggmbh', 'ug', 'haftungsbeschraenkt', 'ohg', 'kgaa', 'gbr', 'partg', 'eg']);
// Kurze Kürzel nur am Ende (sonst träfe es echte Namensteile wie „AG Bau").
const RECHTSFORM_ENDE = new Set(['ag', 'kg', 'se', 'ek', 'ev', 'ekfm', 'ltd', 'inc', 'co', 'und', 'cokg', 'gesellschaft']);
// Allerweltswörter: Übereinstimmung darin belegt keine gemeinsame Firma.
const FUELLWOERTER = new Set(['gesellschaft', 'service', 'technik', 'haustechnik', 'elektrotechnik', 'gebaeudetechnik',
  'bau', 'tiefbau', 'hochbau', 'heizungsbau', 'gruppe', 'group', 'holding', 'betrieb', 'handwerk', 'deutschland',
  'garten', 'landschaftsbau', 'fenster', 'tueren', 'tischlerei', 'schreinerei', 'malerbetrieb', 'inhaber', 'firma', 'test']);

function woerter(name) {
  const s = String(name || '').toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' und ').replace(/\+/g, ' und ')
    .replace(/\be\.?\s?k\.?(?=\s|$)/g, ' ek ').replace(/\be\.?\s?v\.?(?=\s|$)/g, ' ev ')
    .replace(/\be\.?\s?kfm\.?(?=\s|$)/g, ' ekfm ').replace(/\bm\.\s?b\.\s?h\.?/g, ' mbh ');
  const w = s.split(/[^a-z0-9]+/).filter(Boolean).filter(x => !RECHTSFORM.has(x));
  while (w.length > 1 && RECHTSFORM_ENDE.has(w[w.length - 1])) w.pop();
  return w;
}

/** Firmenname ohne Rechtsform, Groß/Klein, Umlaute, Satz- und Leerzeichen. */
export function normFirma(name) { return woerter(name).join(''); }

/** Domain aus E-Mail oder Website; null bei Freemailern und eigenen Domains. */
export function firmenDomain(wert) {
  let d = String(wert || '').trim().toLowerCase();
  if (!d) return null;
  d = d.includes('@') ? d.split('@').pop() : d.replace(/^https?:\/*/, '');
  d = d.replace(/^www\./, '').split(/[/?#:\s]/)[0];
  if (!d.includes('.') || NEUTRALE_DOMAINS.has(d)) return null;
  return d;
}

const normLead = l => String(l || '').trim().replace(/\/+$/, '') || null;
const normPlz = p => (String(p || '').match(/^\s*(\d{4,5})\s*$/) || [])[1] || null;
const domainsVon = k => new Set([firmenDomain(k.email), firmenDomain(k.website_url), firmenDomain(k.website_domain)].filter(Boolean));

function gemeinsamesWort(a, b) {
  const wb = woerter(b);
  return woerter(a).some(x => x.length >= 4 && !FUELLWOERTER.has(x) && wb.includes(x));
}
// „Wombacher" ⊂ „Wombacher Haustechnische": der kürzere Name steckt wortweise im längeren.
function namenEnthalten(a, b) {
  const [kurz, lang] = [woerter(a), woerter(b)].sort((x, y) => x.length - y.length);
  return kurz.some(x => x.length >= 4 && !FUELLWOERTER.has(x)) && kurz.every(x => lang.includes(x));
}

function vergleiche(neu, kunde) {
  const nameNeu = normFirma(neu.firmenname), nameAlt = normFirma(kunde.firmenname);
  const nameGleich = !!nameNeu && nameNeu === nameAlt;
  const dNeu = (neu.emails || []).map(firmenDomain).filter(Boolean);
  const dAlt = domainsVon(kunde);
  const domain = dNeu.find(d => dAlt.has(d)) || null;
  const domainWiderspruch = !domain && dNeu.length > 0 && dAlt.size > 0;
  const plzNeu = normPlz(neu.plz), plzAlt = normPlz(kunde.plz);
  const plzWiderspruch = !!plzNeu && !!plzAlt && plzNeu !== plzAlt;
  const lead = normLead(neu.closeLeadId);

  if (lead && lead === normLead(kunde.close_lead_id)) return { stufe: 'sicher', grund: 'gleicher Close-Lead', rang: 5 };
  if (nameGleich && domain) return { stufe: 'sicher', grund: `gleicher Firmenname und gleiche Domain ${domain}`, rang: 4 };
  if (domain && gemeinsamesWort(neu.firmenname, kunde.firmenname)) return { stufe: 'sicher', grund: `gleiche Domain ${domain}, ähnlicher Firmenname`, rang: 3 };
  if (nameGleich && !domainWiderspruch && !plzWiderspruch) return { stufe: 'sicher', grund: 'gleicher Firmenname', rang: 2 };
  if (nameGleich) return { stufe: 'unsicher', grund: `gleicher Firmenname, aber andere ${domainWiderspruch ? 'E-Mail-Domain' : 'Postleitzahl'}`, rang: 1 };
  if (domain) return { stufe: 'unsicher', grund: `gleiche Domain ${domain}, aber anderer Firmenname`, rang: 1 };
  if (!domainWiderspruch && !plzWiderspruch && namenEnthalten(neu.firmenname, kunde.firmenname)) {
    return { stufe: 'unsicher', grund: 'ähnlicher Firmenname', rang: 0 };
  }
  return null;
}

/**
 * @param {{firmenname?:string, emails?:string[], plz?:string, closeLeadId?:string}} neu
 * @param {Array<object>} kunden  talentone_kunden-Rows
 * @returns {{stufe:'sicher'|'unsicher', kunde:object, grund:string}|null}
 */
export function findeBestandskunde(neu, kunden) {
  const treffer = (kunden || []).map(kunde => ({ kunde, ...(vergleiche(neu, kunde) || {}) })).filter(t => t.stufe)
    .sort((a, b) => (!!a.kunde.archiviert - !!b.kunde.archiviert) || (b.rang - a.rang));
  if (!treffer.length) return null;
  const { kunde, stufe, grund, rang } = treffer[0];
  if (stufe === 'sicher' && kunde.archiviert) return { stufe: 'unsicher', kunde, grund: `${grund}, bestehender Kunde ist archiviert` };
  // Zwei gleich gute aktive Kunden → nicht raten.
  if (stufe === 'sicher' && treffer.some(t => t.kunde.id !== kunde.id && !t.kunde.archiviert && t.rang === rang)) {
    return { stufe: 'unsicher', kunde, grund: `${grund}, passt aber auf mehrere Kunden` };
  }
  return { stufe, kunde, grund };
}

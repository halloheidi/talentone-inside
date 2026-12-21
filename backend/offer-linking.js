// Verknüpfung Angebote ↔ interne Kunden (talentone_kunden).
// Härtet die Auto-Zuordnung (Angebot kann VOR dem Kunden angelegt worden sein,
// oder ohne customer_id-Kontext aus dem globalen Wizard) und ermöglicht
// Nachzuordnung (verwaiste Angebote finden + verknüpfen).

import { supabase } from './supabase.js';
import { findeBestandskunde } from './kunden-dublette.js';

/**
 * Ermittelt die interne talentone_kunden.id für ein Angebot.
 * Reihenfolge: expliziter customer_id → easybill-Cache-Email → Snapshot-Email
 * → Snapshot-Firmenname. E-Mail-Vergleich case-insensitiv (ilike).
 * @returns {Promise<string|null>}
 */
export async function resolveKundeIdForOffer({ customer_id, easybill_customer_id, customer_snapshot }) {
  if (customer_id) return customer_id;
  const snap = customer_snapshot || {};

  const emails = [];
  if (easybill_customer_id) {
    const { data: ebc } = await supabase.from('talentone_easybill_customers')
      .select('email').eq('easybill_id', String(easybill_customer_id)).maybeSingle();
    if (ebc?.email) emails.push(ebc.email);
  }
  if (snap.email) emails.push(snap.email);

  for (const email of emails) {
    const { data: k } = await supabase.from('talentone_kunden')
      .select('id').ilike('email', String(email).trim()).limit(1).maybeSingle();
    if (k?.id) return k.id;
  }

  const firma = snap.company_name || snap.firmenname;
  if (firma) {
    const { data: k } = await supabase.from('talentone_kunden')
      .select('id').ilike('firmenname', String(firma).trim()).limit(1).maybeSingle();
    if (k?.id) return k.id;
  }
  return null;
}

/**
 * Legt einen internen Kunden aus dem Angebots-Snapshot an ("Kunde auch im Tool
 * anlegen"). Bewusst constraint-sicher: status NUR 'wartend'|'aktiv', anrede_form
 * NUR 'du'|'sie' (kleingeschrieben), agentur NUR 'talentone'|'nowagwirth' —
 * sonst wirft die DB 23514. Wirft bei Fehler (Aufrufer surfacen den Grund,
 * schlucken ihn NIE stillschweigend).
 *
 * @param {object} p
 * @param {object} p.snapshot  offer.customer_snapshot
 * @param {string} p.brand     'talentone' | 'nowag_wirth'
 * @returns {Promise<object>} die angelegte Kunden-Row
 */
export async function createKundeFromSnapshot({ snapshot, brand, anredeForm, closeLeadId, duplikatVon, duplikatGrund } = {}) {
  const snap = snapshot || {};
  const firmenname = String(snap.company_name || snap.firmenname || '').trim();
  if (!firmenname) throw new Error('Firmenname fehlt im Angebot.');

  const ansprechpartner = [snap.first_name, snap.last_name].filter(Boolean).join(' ').trim();
  const agentur = brand === 'nowag_wirth' ? 'nowagwirth' : 'talentone';
  // Anrede: Auswahl respektieren (du|sie), sonst B2B-Default 'sie' (nie 'du' ohne Angabe).
  const anrede = (anredeForm === 'du' || anredeForm === 'sie') ? anredeForm : 'sie';

  const kundeData = {
    firmenname,
    ansprechpartner: ansprechpartner || null,
    nachname: snap.last_name || null,
    email: snap.email || null,
    telefon: snap.phone_1 || null,
    strasse: snap.street || null,
    plz: snap.zip_code || null,
    ort: snap.city || null,
    agentur,                 // Constraint: talentone|nowagwirth
    status: 'wartend',       // Constraint: wartend|aktiv (NICHT 'vorbereitung'/'interessent')
    anrede_form: anrede,     // Constraint: du|sie (klein)
    ...(closeLeadId ? { close_lead_id: String(closeLeadId) } : {}),
    ...(duplikatVon ? { duplikat_von: duplikatVon, duplikat_grund: duplikatGrund || null } : {}),
  };

  const { data: kunde, error } = await supabase
    .from('talentone_kunden').insert(kundeData).select().single();
  if (error) throw new Error(error.message);
  return kunde;
}

/**
 * Kunde für ein Angebot ohne Zuordnung: erst Bestand prüfen, dann anlegen.
 * Sicherer Treffer → bestehender Kunde. Unsicher → neuer Kunde mit Markierung
 * „mögliches Duplikat von …" (Kachel auf /heute). Wirft bei Fehler: ohne
 * gelungene Prüfung wird kein Kunde angelegt.
 *
 * @returns {Promise<{kunde:object, neu:boolean, hinweis:string|null}>}
 */
export async function kundeFuerAngebot({ snapshot, brand, anredeForm, closeLeadId, easybillCustomerId } = {}) {
  const snap = snapshot || {};
  const emails = [snap.email];
  if (easybillCustomerId) {
    const { data: ebc } = await supabase.from('talentone_easybill_customers')
      .select('email').eq('easybill_id', String(easybillCustomerId)).maybeSingle();
    emails.push(ebc?.email);
  }
  const { data: kunden, error } = await supabase.from('talentone_kunden')
    .select('id, firmenname, email, website_url, website_domain, plz, close_lead_id, archiviert');
  if (error) throw new Error(`Dublettenprüfung: ${error.message}`);

  const treffer = findeBestandskunde({
    firmenname: snap.company_name || snap.firmenname,
    emails: emails.filter(Boolean), plz: snap.zip_code, closeLeadId,
  }, kunden);

  if (treffer?.stufe === 'sicher') {
    return {
      kunde: treffer.kunde, neu: false,
      hinweis: `Angebot an bestehenden Kunden „${treffer.kunde.firmenname}“ angehängt (${treffer.grund}).`,
    };
  }
  const kunde = await createKundeFromSnapshot({
    snapshot, brand, anredeForm, closeLeadId,
    duplikatVon: treffer?.kunde.id, duplikatGrund: treffer?.grund,
  });
  return {
    kunde, neu: true,
    hinweis: treffer
      ? `Neuer Kunde angelegt, mögliches Duplikat von „${treffer.kunde.firmenname || 'ohne Namen'}“ (${treffer.grund}). Bitte prüfen.`
      : null,
  };
}

/**
 * Verwaiste Angebote (customer_id IS NULL), die zu einem Kunden passen
 * (per E-Mail — Snapshot oder easybill-Cache — oder exaktem Firmennamen).
 * @returns {Promise<Array>}
 */
export async function findVerwaisteAngeboteForKunde(kunde) {
  if (!kunde) return [];
  const { data: offers } = await supabase.from('talentone_offers')
    .select('id, brand, status, easybill_customer_id, customer_snapshot, setup_total, monthly_total, first_month_total, created_at')
    .is('customer_id', null);
  if (!offers?.length) return [];

  const email = (kunde.email || '').toLowerCase().trim();
  const firma = (kunde.firmenname || '').toLowerCase().trim();

  const ebIds = [...new Set(offers.map(o => o.easybill_customer_id).filter(Boolean).map(String))];
  const ebEmailById = {};
  if (ebIds.length) {
    const { data: ebs } = await supabase.from('talentone_easybill_customers')
      .select('easybill_id, email').in('easybill_id', ebIds);
    for (const e of ebs || []) ebEmailById[String(e.easybill_id)] = (e.email || '').toLowerCase();
  }

  return offers.filter(o => {
    const snap = o.customer_snapshot || {};
    const snapEmail = (snap.email || '').toLowerCase();
    const snapFirma = (snap.company_name || snap.firmenname || '').toLowerCase();
    const ebEmail = ebEmailById[String(o.easybill_customer_id)] || '';
    if (email && (snapEmail === email || ebEmail === email)) return true;
    if (firma && snapFirma && snapFirma === firma) return true;
    return false;
  });
}

/**
 * Ordnet ein Angebot einem Kunden zu und zieht verwaiste Rechnungen des
 * Angebots mit nach (customer_id).
 * @returns {Promise<object>} das aktualisierte Angebot
 */
export async function linkOfferToKunde(offerId, kundeId) {
  const { data: offer, error } = await supabase.from('talentone_offers')
    .update({ customer_id: kundeId }).eq('id', offerId).select().single();
  if (error) throw new Error(error.message);
  await supabase.from('talentone_invoices')
    .update({ customer_id: kundeId }).eq('offer_id', offerId).is('customer_id', null);
  return offer;
}

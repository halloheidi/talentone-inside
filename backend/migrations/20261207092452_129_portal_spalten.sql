-- Spaltenansicht der Bewerberliste im Kundenportal.
-- Form: { "reihenfolge": [alle spalten-ids], "ausgeblendet": [ids], "auto": [ids, die nur wegen „leer" aus sind] }
-- Kunde = Standard für alle Stellen; Stelle = Überschreibung (null → Kunden-Satz gilt).
alter table public.talentone_kunden add column if not exists portal_spalten jsonb;
alter table public.talentone_jobs   add column if not exists portal_spalten jsonb;
comment on column public.talentone_kunden.portal_spalten is 'Bewerberliste im Portal: {reihenfolge[], ausgeblendet[]} für alle Stellen';
comment on column public.talentone_jobs.portal_spalten   is 'Bewerberliste im Portal: Überschreibung je Stelle, null = Kunden-Satz';

-- 133 Mögliche Kunden-Duplikate (Angebotsannahme) + Hinweis zur Kundenzuordnung am Angebot.
alter table public.talentone_kunden
  add column if not exists duplikat_von uuid references public.talentone_kunden(id) on delete set null,
  add column if not exists duplikat_grund text;

alter table public.talentone_offers
  add column if not exists kunden_hinweis text;

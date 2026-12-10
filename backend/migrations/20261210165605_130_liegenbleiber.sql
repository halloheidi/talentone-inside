-- 130 Liegenbleiber-Wächter für Stellen in Vorbereitung.
-- Pause je Stelle („Warten auf Kunde bis <Datum>", Pflichtgrund).
alter table public.talentone_jobs
  add column if not exists liegen_pause_bis date,
  add column if not exists liegen_pause_grund text,
  add column if not exists liegen_pause_von text,
  add column if not exists liegen_pause_am timestamptz;

-- Versand-Log: pro Stelle + Stufe + Anlass (seit) höchstens eine Warnung,
-- eine Eskalation, eine Kunden-Erinnerung.
create table if not exists public.talentone_liegenbleiber_meldungen (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.talentone_jobs(id) on delete cascade,
  stufe text not null,
  seit timestamptz not null,
  art text not null check (art in ('warnung', 'eskalation', 'kunden_erinnerung')),
  werktage integer,
  empfaenger text,
  gesendet_am timestamptz not null default now(),
  unique (job_id, stufe, seit, art)
);

-- Erstbeobachtung für Stufen ohne eigenen Zeitstempel (Funnel live seit …).
create table if not exists public.talentone_liegenbleiber_beobachtung (
  job_id uuid not null references public.talentone_jobs(id) on delete cascade,
  stufe text not null,
  erstmals_am timestamptz not null default now(),
  primary key (job_id, stufe)
);

alter table public.talentone_liegenbleiber_meldungen enable row level security;
alter table public.talentone_liegenbleiber_beobachtung enable row level security;

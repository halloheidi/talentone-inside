-- 128: Hintergrund-Läufe (Übersetzung, Creative-Generierung) DB-gestützt.
-- Vorher lagen Läufe nur im Speicher des Backend-Containers; ein Deploy/Neustart
-- brach sie still ab (Hofhelferpaar 04.12.). Jetzt: eine Zeile je Lauf, Fortschritt
-- wird mitgeschrieben, offene Läufe nimmt das Backend beim Start wieder auf.

create table if not exists public.talentone_laeufe (
  id               uuid primary key default gen_random_uuid(),
  job_id           uuid not null references public.talentone_jobs(id) on delete cascade,
  typ              text not null check (typ in ('uebersetzung', 'creatives')),
  status           text not null default 'laeuft' check (status in ('laeuft', 'fertig', 'fehler', 'abgebrochen')),
  gesamt           integer not null default 0,
  fertig           integer not null default 0,
  fehler           jsonb not null default '[]'::jsonb,
  params           jsonb not null default '{}'::jsonb,
  ergebnis         jsonb,
  gestartet_von    text,
  versuche         integer not null default 1,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  beendet_at       timestamptz,
  mail_gesendet_at timestamptz
);

create index if not exists talentone_laeufe_job_idx on public.talentone_laeufe (job_id, created_at desc);
create index if not exists talentone_laeufe_offen_idx on public.talentone_laeufe (status) where status = 'laeuft';

alter table public.talentone_laeufe enable row level security;

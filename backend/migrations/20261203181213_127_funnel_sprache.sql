-- 127: Sprache je Funnel (DE-Funnel + optional PL-Funnel je Stelle).
-- Bestandsfunnels = 'de'. Alle "der Funnel der Stelle"-Abfragen filtern auf 'de';
-- PL-Ad-Copies verlinken den PL-Funnel.
alter table talentone_funnels add column if not exists sprache text not null default 'de';
alter table talentone_funnels drop constraint if exists talentone_funnels_sprache_check;
alter table talentone_funnels add constraint talentone_funnels_sprache_check check (sprache in ('de','pl'));
create index if not exists talentone_funnels_job_sprache_idx on talentone_funnels(job_id, sprache);

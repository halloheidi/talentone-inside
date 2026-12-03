-- 126: Sprachvariante (PL) für Creatives + Ad-Copies einer Stelle.
-- sprache: 'de' (Default, alle Bestandsdaten) | 'pl' (erweiterbar).
-- original_id: verknüpft die Übersetzung mit der deutschen Vorlage. Getrennt von
-- creatives.parent_id (das bleibt für Format-Ableitungen/gezielte Änderungen).
-- Die Originale werden nie verändert; Übersetzungen sind eigene Zeilen.
alter table talentone_creatives add column if not exists sprache text not null default 'de';
alter table talentone_creatives add column if not exists original_id uuid references talentone_creatives(id) on delete set null;
alter table talentone_adcopies  add column if not exists sprache text not null default 'de';
alter table talentone_adcopies  add column if not exists original_id uuid references talentone_adcopies(id) on delete set null;

alter table talentone_creatives drop constraint if exists talentone_creatives_sprache_check;
alter table talentone_creatives add constraint talentone_creatives_sprache_check check (sprache in ('de','pl'));
alter table talentone_adcopies drop constraint if exists talentone_adcopies_sprache_check;
alter table talentone_adcopies add constraint talentone_adcopies_sprache_check check (sprache in ('de','pl'));

create index if not exists talentone_creatives_original_idx on talentone_creatives(original_id) where original_id is not null;
create index if not exists talentone_adcopies_original_idx on talentone_adcopies(original_id) where original_id is not null;

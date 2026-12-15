-- 132 Sprache je Bewerbung + deutsche Fassung der Antworten (fremdsprachige Funnels).
alter table public.talentone_bewerbungen
  add column if not exists sprache text,
  add column if not exists sprache_quelle text,
  add column if not exists uebersetzung jsonb;
comment on column public.talentone_bewerbungen.sprache is 'Sprache des Funnels, aus dem die Bewerbung kam (de, pl, …). Quelle in sprache_quelle (funnel|erkennung).';
comment on column public.talentone_bewerbungen.uebersetzung is 'Deutsche Fassung der Antworten (index-gleich zu antworten) bei sprache<>de. Original bleibt in antworten/raw.';

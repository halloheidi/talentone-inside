-- 131 Projekt-Status „abgebrochen" (Endstatus mit Pflichtgrund, aus der Liegt-zu-lange-Kachel).
alter table public.talentone_projekte
  add column if not exists abbruch_grund text,
  add column if not exists abgebrochen_am timestamptz,
  add column if not exists abgebrochen_von text;

-- Kunden-Kanban: „abgebrochen" zählt wie „abgeschlossen" zur Endgruppe.
create or replace view public.talentone_kunden_status_v as
 WITH p AS (
         SELECT talentone_projekte.kunde_id,
            talentone_projekte.id,
            talentone_projekte.projekt,
            talentone_projekte.status,
            talentone_projekte.created_at,
                CASE
                    WHEN talentone_projekte.status = 'live'::text THEN 'live'::text
                    WHEN talentone_projekte.status = ANY (ARRAY['feedbackschleife'::text, 'hold'::text, 'pausiert'::text]) THEN 'pausiert'::text
                    WHEN talentone_projekte.status = ANY (ARRAY['abgeschlossen'::text, 'abgebrochen'::text]) THEN 'abgeschlossen'::text
                    ELSE 'vorbereitung'::text
                END AS status_gruppe
           FROM talentone_projekte
          WHERE talentone_projekte.kunde_id IS NOT NULL
        )
 SELECT kunde_id,
    (array_agg(status_gruppe ORDER BY (
        CASE status_gruppe
            WHEN 'live'::text THEN 0
            WHEN 'vorbereitung'::text THEN 1
            WHEN 'pausiert'::text THEN 2
            ELSE 3
        END)))[1] AS status_gruppe,
    jsonb_agg(jsonb_build_object('id', id, 'projekt', projekt, 'status', status, 'status_gruppe', status_gruppe) ORDER BY created_at DESC) AS projekte_json
   FROM p
  GROUP BY kunde_id;

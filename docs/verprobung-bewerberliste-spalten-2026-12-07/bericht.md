# Verprobung Bewerberliste: Scrollen, Spaltenansicht, Standardreihenfolge (07.12.2026)

Testkunde: **Testannahme Multi (TEST)**, Stelle „Elektriker“ (`fd30a544…`), Region auf „Köln, Bonn“ gesetzt,
8 Test-Bewerbungen (`@example.com`, Eingang 10–20 Tage zurückdatiert → tauchen in keinem Tages-/Wochenbericht auf).
Geprüft im Kundenportal (`/portal/:token`, Link-Zugang) gegen einen Wegwerf-Container nur mit dem Public-Router
(127.0.0.1, keine Scheduler, Resend leer), lokales Frontend. Nichts deployed.

## Bilder
- `portal-1440.png`, `portal-1280.png`: Standardansicht, Scrollbalken unten immer sichtbar, Schatten rechts.
- `portal-1440-gescrollt.png`, `portal-1280-gescrollt.png`: ganz nach rechts gescrollt, Name-Spalte bleibt stehen (Schatten an der Kante).
- `panel-1440.png`: Panel „Spalten anpassen“.

## Ergebnis
1. **Scrollen:** Tabelle in eigenem Container (`overflow: auto`, `scrollbar-gutter: stable`, eigener Scrollbalken-Stil,
   damit macOS ihn nicht ausblendet). Höhe begrenzt auf Fensterhöhe − 230 px, dadurch sind Kopfzeile (sticky oben)
   und horizontaler Balken immer im Blick. Name sticky links; Schatten rechts, solange es weitergeht.
2. **Spalten anpassen:** Knopf „☷ Spalten n/m“ über der Tabelle. Panel mit allen Spalten (Standard, Funnel,
   Vorqual, eigene), Haken, Ziehen oder ▲▼, „alle an/aus“, „Standard wiederherstellen“.
   Kunde: „Für alle Stellen“ → `talentone_kunden.portal_spalten` (und die Überschreibung dieser Stelle wird gelöscht),
   „Nur für diese Stelle“ → `talentone_jobs.portal_spalten`. Intern: localStorage je Nutzer und Stelle,
   unabhängig vom Kunden. Getestet: Stelle speichern, Kunde speichern (Stelle → null), Standard wiederherstellen.
3. **Standardreihenfolge:** Name, Eingang, Standort, Bearbeitung, Feedback, Kriterien, Funnel, Vorqual, eigene Spalten,
   E-Mail, Telefon, Unterlagen. Intern zusätzlich Anruf/Ampel nach Bearbeitung, Arbeitsspalten nach Kriterien,
   Notiz/GW vor Unterlagen.
   - **Standort** = Antwort auf die Funnel-Frage mit „Standort/Filiale/Niederlassung“ (so heißt sie in den echten
     Funnels). Ausgeblendet, wenn höchstens ein Standort vorkommt (Antworten oder Stellen-Region).
   - **Bei allen leer → aus:** Standort, Kriterien (keine definiert), Funnel-Fragen, Unterlagen, E-Mail/Telefon;
     im Portal auch Vorqual und eigene Spalten. **Intern bleiben Vorqual-/eigene Spalten sichtbar**, auch wenn leer,
     weil das Team sie in der Liste befüllt.
   - Speichern merkt sich „nur wegen leer aus“ als `auto`: Diese Spalten erscheinen von selbst, sobald Werte da sind.
4. **Kopfzeilen:** Funnel-/Vorqual-Fragen in normaler Schreibweise, max. zwei Zeilen, Breite nach Textlänge
   (bis 260 px, danach … ), voller Text im Tooltip. „Was erwartest du von uns?“ standardmäßig aus.

## Nicht geprüft
- Interne Ansicht (Stelle → Bewerber) nicht im Browser gesehen (keine Anmeldung durch mich); gleicher Code, Build ok.

## Technik
- Migration `20261207092452_129_portal_spalten.sql` (bereits auf Prod angewandt, nur zwei nullable Spalten).
- `PUT /api/public/portal/:token/job/:jobId/spalten` `{ ebene: 'kunde'|'stelle', spalten|null }`.
- Testdaten bleiben stehen; entfernen mit
  `delete from talentone_bewerbungen where job_id='fd30a544-0199-431f-bb47-2711bf29366c' and email like '%@example.com';`

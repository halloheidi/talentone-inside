# Hofhelferpaar: DE und PL, 04.12.2026

Stelle: Hofhelferpaar (m/w/d), Job `8fb963de`. Die Stelle läuft **anonym** als „Reiterhof am Niederrhein“, mit neutralem Logo „Hofjobs“.

## Abbruch des ersten Laufs

- Der Übersetzungslauf wurde gegen 10:10 Uhr im Tool gestartet.
- Um 10:11 Uhr (09:11:35 UTC) hat der Deploy `80d3456` den Backend-Container neu erstellt (`--force-recreate`). Der Lauf lag nur im Speicher des Containers und war damit ohne Spur weg.
- Es gibt keine PL-Zeile und keine Zwischenbilder im Storage: Der Abbruch kam beim ersten Creative, bevor ein Bild bezahlt war.
- Das Log des alten Containers ist mit dem Neuaufbau verloren.
- Folge: Läufe sind jetzt DB-gestützt (siehe unten).

## Neuer Lauf

- Gestartet um 10:43 Uhr im Wegwerf-Container auf 127.0.0.1. Er nutzt das Prod-Image `80d3456` mit nur dem Creatives-Router (keine Scheduler) und das Glossar mit „samochód służbowy“.
- Ergebnis: **8/8 fertig, 0 Fehler.**
- Es sind 8 Paare, nicht 9: Das neunte DE-Creative (`e46fb9fd`) ist archiviert.
- Alles bleibt Entwurf; Portal und Review zeigen nur DE.

| # | DE-Hook | PL-Hook | Format | DE-ID | PL-ID |
|---|---|---|---|---|---|
| 1 | NEUER JOB. NEUES ZUHAUSE. | NOWA PRACA. NOWY DOM. | Quadrat | 11fcaf7c | 036ca6b0 |
| 1 | 〃 | 〃 | Story | 9937ad86 | 341e0580 |
| 2 | STATT BÜROALLTAG: HOFLEBEN ZU ZWEIT! | ZAMIAST BIURA: ŻYCIE NA FARMIE WE DWOJE! | Quadrat | 54ae6f3c | db8421fa |
| 2 | 〃 | 〃 | Story | 3ea9f187 | de29808b |
| 3 | WOHNEN UND ARBEITEN? BEI UNS GEHT BEIDES! | MIESZKAĆ I PRACOWAĆ? U NAS MOŻNA OBOJE! | Quadrat | f4c71cee | 02995d9e |
| 3 | 〃 | 〃 | Story | 909681da | 710282ed |
| 4 | HIER SIND PFERDE TEIL EURES ALLTAGS. | TUTAJ KONIE SĄ CZĘŚCIĄ TWOJEJ CODZIENNOŚCI. | Quadrat | 4ada2e7b | 70f44cf0 |
| 4 | 〃 | 〃 | Story | 0f1de567 | ae736d7e |

- Info-Block PL: „PARA POMOCNIKÓW NA GOSPODARSTWIE“, „Kevelaer (Niederrhein) | (k/m)“.
- Vergleichsbilder: `paar1.jpg` bis `paar4.jpg`, je DE Quadrat | PL Quadrat | DE Story | PL Story.

## Identitäts-Leaks

- Geprüft mit `findeLeaks` aus `identitaet.js` und den Identitäts-Tokens des echten Kunden (Firmenname, Ansprechpartner, Domain; 7 Tokens).
- Durchsucht wurden alle übersetzten PL-Texte (Hook, Stelle, Ort, Stichpunkte) und zusätzlich die per Vision gelesenen DE-Texte.
- **Treffer: keine.** In allen 8 PL-Fassungen ist nichts vom echten Kunden zu finden.
- Sichtprüfung der Bilder: In DE und PL steht nur das neutrale Logo „Hofjobs“.
- Der Ort „Kevelaer (Niederrhein)“ steht wie in den DE-Originalen. Er ist kein Identitäts-Token und wurde nicht als Leak gewertet; die Entscheidung ist dieselbe wie bei DE.
- Nichts wurde automatisch geändert.

## Auffälligkeiten (nicht geändert)

- **„Hof“ uneinheitlich:**
  - Der Hook von Motiv 2 sagt „na farmie“, die Stellenzeile „na gospodarstwie“.
  - In den Stichpunkten wechselt es zwischen „na farmie“, „w gospodarstwie“ und „na terenie gospodarstwa“.
  - Ursache: Bei KI-Creatives liest Vision den Info-Block je Bild neu. Der Familien-Cache vereinheitlicht nur Hook, Stelle und Ort, nicht die Stichpunkte.
  - Vorschlag: Glossar-Eintrag „Hof → gospodarstwo“ und die Stichpunkte in den Cache aufnehmen.
- **Stichpunkt unvollständig:** Bei PL-Story 2 (`de29808b`) steht „Po 25 godzin tygodniowo każde“. Hier fehlt „z was“, wie es bei `02995d9e` und `70f44cf0` steht.
- **Hook dicht an der Stellenzeile:** Bei PL-Quadrat 3 (`02995d9e`) sitzt „OBOJE!“ direkt auf der Stellenzeile. Bitte über „Text anpassen“ prüfen.

## Läufe übernehmen Deploys

Das ist im selben Commit wie dieser Bericht ausgerollt.

- **Lauf-Tabelle:** Jeder Übersetzungs- und Creative-Lauf ist eine Zeile in `talentone_laeufe` (Migration 128) mit Fortschritt je Creative.
- **Wiederaufnahme:** Beim Backend-Start werden offene Läufe nach 15 Sekunden wieder aufgenommen, höchstens dreimal. Schon fertige Ergebnisse werden übersprungen, schon bezahlte textfreie Basisbilder wiederverwendet.
- **Creative-Generierung:** Jede fertige Variante wird sofort gespeichert. Vorher geschah das erst nach allen Varianten, und ein Neustart warf die bezahlten Bilder weg.
- **Abbrechen im Tool:** Ein so abgebrochener Lauf bekommt `status='abgebrochen'` und wird beim Start nicht wieder aufgenommen. Das laufende Bild wird noch fertig und gespeichert, danach startet kein weiteres.
- **Anzeige:** Fortschritts-Badge mit Abbrechen-Knopf im Stellen-Kopf, oben in der Leiste auf jeder Seite (laufende Läufe) und auf der Heute-Seite (letzte 24 Stunden). In der Galerie gibt es zusätzlich „✕ Abbrechen“ neben „Übersetze… x/y“.
- **Mail:** Bei Abschluss oder Fehler geht genau eine interne Team-Mail mit Link zur Galerie raus. Beim bewussten Abbrechen gibt es keine Mail.
- **Test** (Wegwerf-Container, Testbetrieb Wirth):
  - Container hart beendet und neu gestartet: Die Übersetzung lief auf 2/2 weiter, die Overlay-Generierung auf 3/3, jeweils ohne Doppelte.
  - Abbrechen: Status „abgebrochen“, wurde beim Neustart nicht wieder aufgenommen.
  - Die Team-Mail wurde im Test nicht wirklich verschickt (kein Mail-Key im Wegwerf-Container).

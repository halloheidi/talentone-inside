# Sonnberg Elektroniker: DE und PL, 03.12.2026

Stelle: Elektroniker für Energie- und Gebäudetechnik (m/w/d), Augsburg, Job `c62d7e57`.

Erzeugt über die regulären Routen auf dem Prod-Stand `238efba`: KI-Modus mit Standard-Stilvorlage, je 1 Variante in Quadrat und Story. Die interne Review-Runde lief als Testmail an Johannes, nicht an den Kunden. Die PL-Fassungen sind interne Entwürfe; Portal und Review zeigen sie nicht.

## Creatives (4 Motive × Quadrat/Story = 8 DE + 8 PL)

| # | DE-Hook | PL-Hook | Format | DE-ID | PL-ID | Hook verschoben | Gesicht verdeckt? |
|---|---|---|---|---|---|---|---|
| 1 | 30 URLAUBSTAGE. KEIN FEILSCHEN. KEIN ERKLÄREN. | 30 DNI URLOPU. BEZ TARGOWANIA. BEZ TŁUMACZENIA. | Quadrat | 8d0586e1 | 56c159a6 | ja | – |
| 1 | 〃 | 〃 | Story | 6e9480c7 | 4519fe87 | ja | – |
| 2 | VERALTETES MESSGERÄT IN DER HAND? MODERNE MESSTECHNIK WARTET. | STARY MIERNIK W DŁONI? NOWOCZESNA APARATURA CZEKA. | Quadrat | d372f2f8 | 96b312e3 | nein | – (kein Gesicht im Bild) |
| 2 | 〃 | 〃 | Story | dcd10df1 | 5cb86089 | nein | – (kein Gesicht im Bild) |
| 3 | FIRMENWAGEN – AUCH PRIVAT. DEIN FEIERABEND BEGINNT VOR DER HAUSTÜR. | AUTO SŁUŻBOWE — TAKŻE PRYWATNIE. TWÓJ WIECZÓR ZACZYNA SIĘ PRZED DOMEM. | Quadrat | ba398ae5 | 2022ba09 | ja | – |
| 3 | 〃 | 〃 | Story | 8716f9c4 | 3c289e05 | ja | – |
| 4 | ALLES DABEI. AUSSER IMPROVISATION. | WSZYSTKO NA MIEJSCU. OPRÓCZ IMPROWIZACJI. | Quadrat | c17dfc60 | dddf78df | nein | – |
| 4 | 〃 | 〃 | Story | ac21e287 | 68965850 | ja | **⚠️ ja (Warnung gesetzt)** |

Gemeinsamer Info-Block PL: „ELEKTRYK DS. ENERGETYKI I TECHNIKI BUDYNKOWEJ“, „Augsburg | (k/m)“, Stichpunkte aus den Benefits.

**„Gesicht verdeckt?“: 1 von 8, PL-Story 4 (`68965850`).** Das System fand keine ganz freie Lage und hat die Warnung gesetzt. Auf dem Bild selbst liegt der Hook über dem Kopf des Monteurs, nicht auf dem Gesicht; der Hinweis ist eher vorsichtig. Bitte über „Text anpassen“ prüfen.

Vergleichsbilder (je DE Quadrat | PL Quadrat | DE Story | PL Story): `paar1.jpg` bis `paar4.jpg`.

## Ad-Copies (3 DE + 3 PL)

| Stil | DE-ID | PL-ID | DE-Headline 1 | PL-Headline 1 |
|---|---|---|---|---|
| benefit | c1fc9554 | 7932bc2e | Dein Können endlich fair bezahlt | Twoje umiejętności wreszcie dobrze płatne |
| kompakt | 7f4af8c1 | d7fdc5d1 | Firmenwagen inklusive Privatnutzung | Auto służbowe też prywatnie |
| emotional | 1d5403f6 | a820b8f4 | Endlich fair bezahlt für dein Können | Wreszcie zarabiasz, ile jesteś wart |

## Auffälligkeiten

- **Fehler und Fix:** Bei „emotional“ scheiterte die PL-Übersetzung zweimal mit „kein gültiges JSON“. Claude schloss polnische Zitate („dzięki") mit einem ASCII-Anführungszeichen. Der Fix in `backend/claude.js` repariert das nur, wenn das normale Parsen fehlschlägt. Er ist noch nicht deployt; erzeugt wurde die Fassung im Wegwerf-Container mit dem Fix. Derselbe Fehler trat beim ersten DE-Lauf von „emotional“ auf.
- **Wortwahl:** Weihnachtsgeld heißt im PL-Kompakttext „trzynastka“ (13. Gehalt), sonst „dodatek świąteczny“. Das sollte jemand mit Polnisch-Kenntnis prüfen.
- **Platzhalter:** „[Funnel-Link wird ergänzt]“ bleibt in allen Copies stehen, bis der Funnel steht.
- **KI-Artefakte in DE:** In Quadrat 2, Story 2 und Story 3 ist ein leerer gestrichelter Rahmen neben dem Logo zu sehen. Die DE-Stories haben unten einen unscharfen Streifen. Die PL-Fassungen haben beides nicht, weil der Text entfernt und das Bild neu aufgebaut wird.

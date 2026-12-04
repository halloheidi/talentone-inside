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
- **Wortwahl:** Weihnachtsgeld hieß im PL-Kompakttext „trzynastka“ (13. Gehalt), sonst „dodatek świąteczny“. Vereinheitlicht, siehe Nachtrag.
- **Platzhalter:** „[Funnel-Link wird ergänzt]“ bleibt in allen Copies stehen, bis der Funnel steht.
- **KI-Artefakte in DE:** Leerer gestrichelter Rahmen neben dem Logo, behoben (siehe Nachtrag). Die DE-Stories haben unten einen unscharfen Streifen. Die PL-Fassungen haben beides nicht, weil der Text entfernt und das Bild neu aufgebaut wird.

## Nachtrag 03.12. (nach Deploy `adc3d91`)

### Gestrichelter Rahmen am Logo

**Ursache:** Die KI hat den Rahmen selbst ins Bild gemalt. Es ist kein Overlay und keine leere Logo-Platte oder Pill. Der Bild-Prompt verlangt „oben rechts einen ruhigen Bereich (~22 % × 18 %) für das Logo freihalten“. gpt-image-2 deutet das manchmal als Layout-Platzhalter und zeichnet einen gestrichelten Kasten oder einen Eckwinkel. Das Logo-Overlay danach ist kleiner (Story: 16 % Breite, anders positioniert) und deckt den Kasten nur teilweise ab.

**Fix** (`backend/imagegen.js`): Neue Regel `KEIN_LOGO_PLATZHALTER` in allen drei Logo-Freihalte-Anweisungen: KI-Modus, Foto-Modus und Foto-Overlay. Sie verbietet ausdrücklich Rahmen, gestrichelte Linien, Boxen und Platzhalter; an der Stelle soll die Szene selbst zu sehen sein. Noch nicht deployt.

**Sonnberg neu gerendert:** Betroffen waren nur 2 von 8 DE-Bildern, nicht 3. Story 2 (`dcd10df1`) hat keinen Rahmen, das war im ersten Bericht falsch zugeordnet. Bearbeitet wurde per gezielter Bildänderung auf dem logofreien Rohbild; danach wurde das Logo neu aufgelegt. Motiv und Texte sind unverändert. Die Bilder wurden in derselben Zeile ersetzt, damit PL-Verknüpfung und Review-Auswahl erhalten bleiben.

| Creative | Format | alt (bild_url) | neu |
|---|---|---|---|
| d372f2f8 | Quadrat 2 | quadrat-1796310692298-tgo8fb.png | quadrat-edit-1796321248750-2dbq7y.png |
| 8716f9c4 | Story 3 | story-1796310778551-v6emng.png | story-edit-1796321316057-yitcaz.png |

**Andere Kunden, letzte 14 Tage:** 118 DE-Bild-Creatives aus 9 Stellen, archivierte eingeschlossen, per Sichtprüfung der Logo-Ecke. Treffer:

| Kunde | Creative | Format | Art | Status |
|---|---|---|---|---|
| Elektrotechnik Sonnberg | d372f2f8 | Quadrat | gestrichelt | aktiv, **behoben** |
| Elektrotechnik Sonnberg | 8716f9c4 | Story | gestrichelt | aktiv, **behoben** |
| PERMATON | d27df2da | Story | Eckwinkel um das Logo | **aktiv, offen** |
| PERMATON | a682c8f8 | Story | Eckwinkel | archiviert |
| PERMATON | 1568d933 | Story | gestrichelt | archiviert |
| PERMATON | 81fb79ac | Story | gestrichelt | archiviert |
| PERMATON | 0e2b8319 | Quadrat | gestrichelt | archiviert |
| PERMATON | b0c06478 | Story | gestrichelt | archiviert |
| Fensterbau Knaak | 4ab5fff7 | Story | gestrichelt | archiviert |
| Fensterbau Knaak | 063e8ae8 | Story | Linienrahmen | archiviert |
| Fensterbau Knaak | ab8122d6 | Story | gestrichelt | archiviert |
| Jürgen Schwarz Heizungsbau | 0acb70a5 | Story | Eckwinkel orange | archiviert |
| Keime Fenster und Türen | 20702bb7 | Quadrat | gestrichelt | archiviert |
| VReSH energie | e46fb9fd | Quadrat | gestrichelt | archiviert |

Am häufigsten betroffen sind Stories (10 von 14). Verwandt, aber kein Rahmen: Jürgen Schwarz `1bbfb0d2` (archiviert) zeigt einen logoähnlichen Schwung, den die KI gemalt hat. Testbetrieb Wirth `0ace9bf0` ließ sich beim Scan nicht laden und ist nicht geprüft.

### Weihnachtsgeld und Glossar

- „trzynastka“ ist raus: PL-Kompakt `d7fdc5d1` sagt jetzt „dodatek świąteczny i urlopowy“.
- Auch die dritte Variante „dodatkowe wynagrodzenie świąteczne“ wurde vereinheitlicht: PL-Emotional `a820b8f4` und die PL-Story `4519fe87` (Text neu gerendert).
- Alle Sonnberg-PL-Texte sagen jetzt „dodatek świąteczny“.
- Neues Glossar `backend/uebersetzungs-glossar.js` mit rund 40 DE→PL-Fachbegriffen (Zulagen, Fahrzeug, Vertrag, Berufe, Bewerbung).
  - Jeder Eintrag hat eine verbindliche Übersetzung und, wo nötig, eine Liste verbotener Varianten.
  - Es wird in alle drei Übersetzungswege eingespielt: Textfelder, Vision-Lesen der KI-Creatives und Ad-Copies.
  - Nachkontrolle: Taucht trotzdem eine verbotene Variante auf, korrigiert ein zweiter, gezielter Aufruf nur diesen Begriff.
- Test im Wegwerf-Container: „Weihnachtsgeld“ → „dodatek świąteczny“, „Firmenwagen“ → „auto służbowe“.
- Offen für Polnisch-Kenntnis: Die Sonnberg-PL-Texte schreiben „Samochód służbowy“; das Glossar sagt künftig „auto służbowe“. Beides ist korrekt, aber uneinheitlich.

### Funnel je Sprache

- Migration 127 (`talentone_funnels.sprache`, Default „de“, auf Prod angewendet, additiv): Bestandsfunnels sind DE.
- Funnel-Bereich: Leiste „Funnels dieser Stelle“ mit DE/PL-Badge, Typ und Status je Funnel. Ein Klick wechselt den Funnel; „+ PL-Funnel anlegen“ öffnet die normale Typ-Auswahl für die PL-Fassung. Perspective-Anlage für PL setzt eine Polnisch-Anweisung in den Prompt.
- Creative-Galerie: Beim Filter „Polnisch“ (oder „Alle“) steht „Ziel-Funnel: PL-Funnel (Typ · live/Entwurf)“ mit Link. Ohne PL-Funnel erscheint eine Warnung.
- Ad-Copies: „Links aktualisieren“ setzt je Sprache den eigenen Funnel ein, DE → DE-Funnel und PL → PL-Funnel. Ohne PL-Funnel behalten PL-Copies den Platzhalter, ein DE-Link wird dort ersetzt. Beim Übersetzen gilt dasselbe.
- „Neu generieren“ einer PL-Copy ist gesperrt, weil es deutschen Text schreiben würde.
- Portal, Kunden-Review, Export, Go-Live-Checkliste und Bewerbungen: Sie lesen ausdrücklich den DE-Funnel, damit ein neuer PL-Funnel dort nichts verdrängt.
- Sonnberg-Stand: ein DE-Funnel (Perspective, noch nicht live), kein PL-Funnel. Die Galerie zeigt dort also die Warnung.

## Nachtrag 04.12. (nach Deploy `80d3456`)

### PERMATON `d27df2da` – schon beim Kunden; bereinigte Fassung als neue Zeile

Story mit Eckwinkel um das Logo, Job `5aff3612`, erzeugt am 30.11. als Bearbeitung von `a682c8f8`.

- Sie steht in der Auswahl der Kunden-Review-Runde 1 (`a42512af`). Diese Auswahl wird nur beim echten Versand geschrieben, nie bei einer Testmail. Die Story ging also per Review-Mail an PERMATON.
- Die Runde steht auf „Änderungen“, mit letzter Kundenantwort am 03.12. Die Kommentare betreffen den Funnel-Standort (Karlsfeld statt Grassau) und den Ad-Copy-Text (JobRad, „kein Lebenslauf nötig“). Zum Rahmen gibt es keinen Kommentar.
- Ein Austausch in derselben Zeile hätte das Bild auf der Review-Seite des Kunden still verändert, deshalb ist das Original unverändert geblieben.
- **Bereinigt als neue Zeile `ebf385a6`** (`parent_id` = `d27df2da`, per gezielter Bildänderung). Der Eckwinkel ist weg, Texte und Layout sind gleich. Bei den Händen auf dem Plan gibt es kleine Abweichungen, wie sie bei KI-Bildänderungen üblich sind.
- **Runde 1 bleibt unverändert:** Ihre Auswahl enthält weiter nur `d27df2da`. Die Review-Seite zeigt nur die gespeicherte Auswahl; `ebf385a6` ist für den Kunden also nicht sichtbar.
- **Runde 2 ist nicht angelegt und nicht versendet.** Eine vorab angelegte Runde-2-Zeile wäre sofort unter dem bestehenden Review-Link des Kunden sichtbar, weil die Seite immer die höchste Runde zeigt. Runde 2 entsteht automatisch beim nächsten Versand, weil der Kunde mit „Änderungen“ geantwortet hat.
- **Beim Versand von Runde 2 beachten:** Die Export-Seite hakt alle aktiven Creatives vor. Dann `ebf385a6` angehakt lassen und das Original `d27df2da` abhaken, sonst gehen beide raus.

### Glossar: „samochód służbowy“

- Firmenwagen und Firmenfahrzeug werden jetzt zu „samochód służbowy“. Als verbotene Varianten gelten „auto służbowe“, „samochód firmowy“ und „auto firmowe“. Die Nachkontrolle erkennt „AUTO SŁUŻBOWE“ als Verstoß.
- Am 04.12. umgestellt, alle Sonnberg-PL-Texte sagen jetzt „samochód służbowy“:
  - die Ad-Copies `d7fdc5d1`, `7932bc2e` und `a820b8f4`, je eine Überschrift (jetzt „Samochód służbowy + użytek prywatny“ bzw. „Samochód służbowy – też prywatnie“);
  - Motiv 3 Quadrat `2022ba09` und Story `3c289e05`: Hook „SAMOCHÓD SŁUŻBOWY — TAKŻE PRYWATNIE. …“ und Stichpunkt „Samochód służbowy do użytku prywatnego“ neu gerendert. Das war nur ein Text-Render ohne Bild-Credits, die Zeilen sind dieselben.

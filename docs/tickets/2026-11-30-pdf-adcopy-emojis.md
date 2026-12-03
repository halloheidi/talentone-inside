# Ticket: Emojis im Ad-Copy-PDF-Export fehlen

**Erfasst:** 30.11.2026 (Verprobung PL-Sprachvariante)
**Status:** offen, nicht eingeplant
**Betrifft:** `backend/exports.js` (PDF-Export der Ad-Copies), heute schon DE in Prod

## Befund
- PDFKit kann keine Farb-Emojis setzen. Die Schrift im Export hat keine Emoji-Glyphen.
- **DE (Prod, Helvetica):** Emojis erscheinen als Zeichensalat, z. B. `Ø=Ý`.
- **PL (neu, Unicode-TTF FreeSans/Arial):** Emojis erscheinen als leere Kästchen (Tofu). Die polnischen Sonderzeichen ą ć ę ł ń ó ś ź ż sind korrekt.
- Der Text in der App und bei Meta ist nicht betroffen, nur das PDF.

## Lösungswege (zur Entscheidung)
1. **Emojis im PDF weglassen.** Vor dem Schreiben per Regex (`\p{Extended_Pictographic}` + ZWJ/Variation Selectors) entfernen und Zeilenanfänge sauber halten. Schnell und sicher, aber das PDF weicht optisch vom Original ab.
2. **Emojis als Bild einsetzen.** Twemoji- oder Noto-PNG je Emoji inline zeichnen. Originalgetreu, aber deutlich mehr Aufwand (Zeilenumbruch, Größe, Assets im Image).
3. **PDF per Puppeteer (HTML → PDF) erzeugen.** Chromium rendert Emojis mit Noto Color Emoji im Container. Saubere Lösung, setzt aber das Paket `font-noto-emoji` im Image voraus und baut den Export um.

## Reproduktion
Ad-Copy mit Emojis (z. B. 🔧 ✅) → Export „PDF“ → Emoji-Stellen prüfen.

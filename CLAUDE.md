# TalentOne Inside – Arbeitsregeln

## Infrastruktur
- **VPS:** `root@69.62.116.44`, Repo unter `/root/talentone-inside` (docker compose: backend + frontend). Live: https://inside.talent-one.de, Health `/api/health`.
- **Supabase-Projekt:** `fhvkbnbjnorsmsvrjizl`.
- **Secrets:** stehen in `backend/.env.local` auf dem VPS. Nie im Chat ausgeben, nie committen.

## Freigaben
- **Deploy nur auf das Wort „Ausrollen“.** Vorher kein Commit auf main, kein `git pull` auf dem VPS, kein Rebuild.
- Deploy: `git pull && docker compose up -d --build --force-recreate` (ohne `--force-recreate` laufen die alten Container weiter), danach `docker ps` und Health prüfen.
- **Funnels bleiben Entwurf**, bis „veröffentlichen“ gesagt wird.
- Credits (Bild/Video/KI) nur im jeweils freigegebenen Umfang.

## Testen
- Testkunden: **„Testbetrieb Wirth (TEST)“**, **„Testannahme Monteur (TEST)“**, **„Testannahme Multi (TEST)“**.
- **Keine Tests an echten Kunden**, keine neuen Zeilen bei echten Kunden.
- Test-Instanzen auf dem VPS nur mit Einzelrouten (Wegwerf-Container mit Harness, nur `127.0.0.1`). **Nie eine zweite `server.js`-Instanz starten:** deren Scheduler würden Jobs und Mails doppelt auslösen.

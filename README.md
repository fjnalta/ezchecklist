<p align="center"><img src="public/img/logo.svg" alt="" width="140"></p>

# ezChecklist

Checklisten und Einkaufslisten gemeinsam führen, live auf allen Geräten. Selbst gehostet, installierbar als App auf iPhone, Android und Desktop.

- **Listen** privat führen, mit einzelnen Personen teilen (lesen oder bearbeiten) oder per Link für alle öffnen
- **Live**: Änderungen erscheinen sofort bei allen anderen
- **Offline**: Die App startet ohne Netz; Änderungen werden gespeichert und später übertragen. Konflikte werden angezeigt statt überschrieben
- **Verwaltung** für Admins: Konten anlegen, sperren und löschen, Passwörter zurücksetzen, alle Listen bearbeiten
- **Angemeldet bleiben**, auch nach einem Neustart von Browser oder Server
- Heller und dunkler Modus im Design der ezlife-Familie

Node.js, Express, MySQL 9.7 und HTML/CSS/JavaScript ohne Framework oder Build-Schritt.

## Schnellstart

Voraussetzung: Docker mit Compose-Plugin.

```sh
git clone https://github.com/fjnalta/ezchecklist.git
cd ezchecklist
./scripts/setup.sh              # legt .env mit zufälligen Zugangsdaten an
docker compose up -d --build
```

Danach läuft ezChecklist auf `http://<server>:3000`. Registriere dein Konto und mache es zum Admin:

```sh
docker compose exec app node src/cli/set-admin.js <benutzername>
```

> Installation auf dem Home-Bildschirm und Offline-Betrieb erlauben Browser nur über **HTTPS**. Die Einrichtung mit Reverse Proxy steht in der [Installationsanleitung](docs/INSTALLATION.md#4-https-einrichten).

## Dokumentation

| Dokument | Inhalt |
|---|---|
| [INSTALLATION](docs/INSTALLATION.md) | Installation, HTTPS, iPhone, Updates, Fehlersuche |
| [CONFIGURATION](docs/CONFIGURATION.md) | Alle Umgebungsvariablen |
| [BACKUP](docs/BACKUP.md) | Sicherung und Wiederherstellung |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Aufbau, Entscheidungen, Sicherheitskonzept |
| [DATABASE](docs/DATABASE.md) | Tabellen und Migrationen |
| [API](docs/API.md) | HTTP-Schnittstelle |
| [CHANGELOG](CHANGELOG.md) | Änderungen je Version |

## Entwicklung

Benötigt Node.js ab Version 24 und Docker für die Datenbank.

```sh
npm ci --ignore-scripts
./scripts/test-db.sh            # Wegwerf-MySQL auf Port 33306
npm test                        # API, Datenbank, Client-Logik, PWA
npm run test:e2e                # echter Browser (Chromium)
./test/docker-smoke.sh          # Installation, Update, Absturz, Backup in Docker
```

App lokal gegen die Testdatenbank starten:

```sh
SESSION_SECRET=nur-fuer-die-entwicklung-1234567890 DB_PORT=33306 DB_USER=ezc \
DB_PASSWORD=testpw DB_NAME=ezchecklist_test DB_SSL=local npm start
```

Die Tests leeren die Datenbank, deren Name `test` enthalten muss. Ein anderer Browser lässt sich mit `CHROMIUM_PATH` wählen. Bei jedem Push führt GitHub Actions alle Tests aus.

## Lizenz

[MIT](LICENSE). Die Schrift Nunito steht unter der [SIL Open Font License](public/fonts/LICENSE.txt).

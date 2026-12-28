# Changelog

Format nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionen nach [SemVer](https://semver.org/lang/de/).

## [1.1.0] - 2026-12-29

### Neu

- Admin-Rechte, vergeben über `src/cli/set-admin.js` oder durch andere Admins
- Bereich „Verwaltung“: Konten suchen, anlegen, sperren, löschen, Passwort zurücksetzen; alle Listen suchen, bearbeiten und löschen
- Gesperrte Konten verlieren sofort den Zugriff
- Migration `002_admin.sql` ergänzt zwei Spalten in `users`, vorhandene Daten bleiben unverändert

## [1.0.0] - 2026-12-29

Erste Version, neu entwickelt.

### Neu

- Registrierung mit CAPTCHA, Anmeldung, dauerhafte Sitzungen, Passwort ändern
- Private, geteilte und öffentliche Listen, Lese- und Schreibrechte, Freigabelinks
- Einträge mit Menge, Abhaken, Bearbeiten, Löschen mit Rückgängig
- Live-Aktualisierung über Server-Sent Events
- Installierbare PWA mit Offline-Betrieb und Konfliktauflösung
- Docker-Setup mit MySQL 9.7, Migrationen, Backup- und Restore-Skripte

### Behoben (gegenüber der früheren Anwendung)

- „CAPTCHA ist falsch oder abgelaufen“ trotz richtiger Eingabe: Die Lösung liegt nicht mehr in der Session, siehe [ARCHITECTURE](docs/ARCHITECTURE.md#captcha)
- `caching_sha2_password`/RSA-Public-Key-Fehler: Die Datenbankverbindung läuft immer über TLS, siehe [ARCHITECTURE](docs/ARCHITECTURE.md#datenbankverbindung)

# Installation

## 1. Voraussetzungen

- Linux-Server mit 64-Bit-Prozessor (x86_64 oder ARM64, z. B. Raspberry Pi 4/5) und etwa 1 GB freiem Arbeitsspeicher
- [Docker Engine](https://docs.docker.com/engine/install/) mit Compose-Plugin (`docker compose version`)
- Für iPhone-App und Offline-Betrieb: eine Domain und HTTPS

Dein Benutzer muss Docker verwenden dürfen: `sudo usermod -aG docker $USER`, danach neu anmelden. Achtung: Die Gruppe `docker` hat praktisch Root-Rechte. Alternativ stellst du den Befehlen `sudo` voran.

## 2. Herunterladen und einrichten

```sh
git clone https://github.com/fjnalta/ezchecklist.git
cd ezchecklist
./scripts/setup.sh
```

`setup.sh` legt die Datei `.env` mit zufälligen Zugangsdaten an. Eine vorhandene `.env` bleibt unverändert.

> **Die Datenbank-Passwörter in `.env` nach dem ersten Start nicht mehr ändern.** MySQL übernimmt sie nur beim allerersten Start ([Passwort nachträglich ändern](CONFIGURATION.md#datenbank)).

## 3. Starten

```sh
docker compose up -d --build
docker compose ps
```

Beim ersten Start werden Zertifikate, Datenbank und Tabellen angelegt, das dauert bis zu einer Minute. Wenn `app` und `db` als `healthy` angezeigt werden, öffne `http://<server>:3000` und registriere dein Konto. Mache es anschließend zum Admin:

```sh
docker compose exec app node src/cli/set-admin.js <benutzername>
```

Nach dem Neuladen der Seite erscheint oben „Verwaltung“ (auf dem Handy ein Schild-Symbol).

Soll sich danach niemand mehr selbst registrieren: `REGISTRATION_ENABLED=false` in `.env`, dann `docker compose up -d`. Admins können in der Verwaltung weiterhin Konten anlegen.

## 4. HTTPS einrichten

Browser erlauben Service Worker, und damit App-Installation und Offline-Betrieb, nur über HTTPS. Die App selbst spricht HTTP, das Zertifikat übernimmt ein Reverse Proxy.

1. DNS: `checklist.ezlife.eu` auf deinen Anschluss zeigen lassen, im Router die Ports 80 und 443 an den Server weiterleiten.
2. In `.env`:

   ```ini
   APP_URL=https://checklist.ezlife.eu
   TRUST_PROXY=1
   APP_BIND=127.0.0.1
   ```

   `APP_BIND=127.0.0.1` gilt, wenn der Proxy auf demselben Rechner läuft. Danach `docker compose up -d`.
3. Proxy einrichten.

**nginx** (Zertifikat z. B. mit `certbot certonly --nginx -d checklist.ezlife.eu`):

```sh
sudo cp docker/nginx.proxy.example.conf /etc/nginx/ezchecklist-proxy.conf
sudo cp docker/nginx.example.conf /etc/nginx/conf.d/ezchecklist.conf
sudo nginx -t && sudo systemctl reload nginx
```

`http2 on;` setzt nginx 1.25.1 voraus. Bei älteren Versionen stattdessen `listen 443 ssl http2;` schreiben.

**Caddy** (kümmert sich selbst um das Zertifikat):

```
checklist.ezlife.eu {
    reverse_proxy 127.0.0.1:3000
}
```

Andere Proxys müssen `X-Forwarded-For` und `X-Forwarded-Proto` setzen und dürfen `text/event-stream` nicht puffern.

## 5. Auf dem iPhone installieren

1. Seite in **Safari** öffnen
2. Teilen-Symbol, dann „Zum Home-Bildschirm“ und „Hinzufügen“
3. App vom Home-Bildschirm öffnen und einmal anmelden

iOS trennt die Daten der App von Safari, deshalb ist diese eine Anmeldung nötig. Danach bleibt man angemeldet.

Freigabelinks öffnet iOS immer im Browser, nicht in der installierten App.

## 6. Aktualisieren

```sh
./scripts/backup.sh
git pull
docker compose up -d --build
```

Datenbankänderungen spielt die App beim Start selbst ein, vorhandene Daten bleiben erhalten. Geöffnete Apps bieten die neue Version zum Aktualisieren an.

Innerhalb von MySQL 9.7 bringt `docker compose pull db certs` vor dem `up` die neuesten Fehlerkorrekturen. Ein Wechsel auf eine andere MySQL-Hauptversion lässt sich nicht zurücknehmen, vorher unbedingt sichern.

## 7. Betrieb

| Aufgabe | Befehl |
|---|---|
| Protokoll ansehen | `docker compose logs -f app` |
| Neu starten | `docker compose restart app` |
| Stoppen, Daten bleiben | `docker compose down` |
| Admin-Rechte vergeben | `docker compose exec app node src/cli/set-admin.js <benutzername>` |
| Admin-Rechte entziehen | `docker compose exec app node src/cli/set-admin.js <benutzername> --revoke` |
| Passwort zurücksetzen | `docker compose exec app node src/cli/reset-password.js <benutzername>` |
| Backup | `./scripts/backup.sh` ([Details](BACKUP.md)) |

> `docker compose down -v` löscht die Datenbank **endgültig**.

## 8. Verwaltung für Admins

| Bereich | Möglichkeiten |
|---|---|
| Benutzer | Suchen, anlegen, sperren und entsperren, Passwort zurücksetzen, Admin-Rechte vergeben und entziehen, löschen |
| Listen | Alle Listen suchen, öffnen, bearbeiten, teilen und löschen, auch private |

- **Sperren** meldet alle Geräte ab und verhindert die Anmeldung. Die Listen bleiben erhalten, auch für Eingeladene und über Freigabelinks.
- **Löschen** entfernt das Konto und alle eigenen Listen endgültig, auch für alle, mit denen sie geteilt sind.
- **Neue Passwörter** erzeugt der Server zufällig und zeigt sie genau einmal an.
- Das eigene Konto lässt sich hier nicht ändern. So bleibt immer mindestens ein Admin übrig.
- Änderungen an Konten stehen im Protokoll: `docker compose logs app | grep Verwaltung`

> Admins können private Listen lesen. Weise andere Benutzer darauf hin.

## Fehlersuche

| Problem | Ursache und Lösung |
|---|---|
| `Bitte zuerst ./scripts/setup.sh ausfuehren` | `.env` fehlt oder ist unvollständig. |
| App startet nicht, `ER_ACCESS_DENIED_ERROR` im Protokoll | `DB_PASSWORD` wurde nach dem ersten Start geändert ([Lösung](CONFIGURATION.md#datenbank)). |
| „Die Anfrage wurde aus Sicherheitsgründen abgelehnt“ | `APP_URL` stimmt nicht mit der Adresse im Browser überein. |
| Protokoll meldet, dass `TRUST_PROXY` fehlt | Hinter einem Proxy `TRUST_PROXY=1` setzen, sonst teilen sich alle ein Anfragelimit. |
| Abgemeldet nach Wechsel von `http://` zu `https://` | Beabsichtigt, beide haben getrennte Cookies. Einmal neu anmelden. |
| „Zum Home-Bildschirm“ öffnet nur ein Lesezeichen, kein Offline-Betrieb | Seite wird über `http://` aufgerufen. HTTPS einrichten. |
| Änderungen anderer kommen verspätet | Der Proxy puffert, siehe Abschnitt 4. |

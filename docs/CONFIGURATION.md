# Konfiguration

Alle Einstellungen stehen in `.env` neben `docker-compose.yml`. Änderungen gelten nach `docker compose up -d`. Fehlt ein Pflichtwert oder ist einer ungültig, startet die App nicht und nennt den Grund im Protokoll.

`.env` enthält Zugangsdaten. Sie ist von Git ausgeschlossen und gehört ins [Backup](BACKUP.md).

## Adresse

| Variable | Standard | Bedeutung |
|---|---|---|
| `APP_URL` | leer | Öffentliche Adresse, z. B. `https://checklist.ezlife.eu`. Dient der CSRF-Prüfung, wenn der Proxy den `Host`-Header verändert. |
| `APP_PORT` | `3000` | Port auf dem Server |
| `APP_BIND` | `0.0.0.0` | Netzwerkadresse auf dem Server. Mit Proxy auf demselben Rechner `127.0.0.1`. |
| `TRUST_PROXY` | leer | Anzahl der Reverse Proxys vor der App, meist `1`, oder eine kommagetrennte Liste ihrer Adressen. Ohne Proxy leer lassen, sonst können Clients ihre IP-Adresse fälschen. `true` wird deshalb abgelehnt. |

## Konten

| Variable | Standard | Bedeutung |
|---|---|---|
| `REGISTRATION_ENABLED` | `true` | `false` verhindert neue Konten. |
| `SESSION_TTL_DAYS` | `180` | Tage ohne Nutzung, nach denen ein Gerät abgemeldet wird (1 bis 400). Jede Nutzung verlängert die Frist. |
| `SESSION_SECRET` | Pflicht | Mindestens 32 Zeichen, signiert die Cookies. Eine Änderung meldet alle Geräte ab. |

## Datenbank

| Variable | Standard | Bedeutung |
|---|---|---|
| `DB_PASSWORD` | Pflicht | Passwort der App |
| `DB_ROOT_PASSWORD` | Pflicht | Passwort des MySQL-Administrators |
| `DB_NAME` | `ezchecklist` | Name der Datenbank |
| `DB_USER` | `ezchecklist` | Datenbankbenutzer der App |
| `DB_POOL_SIZE` | `10` | Gleichzeitige Verbindungen |

MySQL übernimmt diese Werte nur, solange das Volume leer ist. So änderst du das Passwort später:

```sh
docker compose exec db sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -u root'
mysql> ALTER USER 'ezchecklist'@'%' IDENTIFIED BY 'neues-passwort';
```

Danach `DB_PASSWORD` in `.env` anpassen und `docker compose up -d` ausführen.

## Betrieb ohne Docker

Zusätzlich zu den obigen Variablen:

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | `3000` | Port der App |
| `DB_HOST` | `127.0.0.1` | Adresse der Datenbank |
| `DB_PORT` | `3306` | Port der Datenbank |
| `DB_SSL` | `verify-ca` | `verify-ca` verschlüsselt und prüft das Serverzertifikat gegen `DB_SSL_CA`. `local` verschlüsselt ohne Prüfung und ist nur für `localhost` erlaubt. |
| `DB_SSL_CA` | Pflicht bei `verify-ca` | Pfad zum CA-Zertifikat. MySQL erzeugt eines als `ca.pem` im Datenverzeichnis. |

## Feste Grenzen

| Bereich | Grenze |
|---|---|
| Anfragen je IP-Adresse | 900 pro Minute |
| Fehlgeschlagene Anmeldungen | 10 in 15 Minuten je IP-Adresse und Benutzer, 50 in 15 Minuten je IP-Adresse, 100 pro Stunde je Benutzer |
| Registrierungen je IP-Adresse | 10 pro Stunde |
| CAPTCHAs je IP-Adresse | 60 in 10 Minuten; gültig 10 Minuten und 5 Versuche |
| Listen je Benutzer | 500 |
| Einträge je Liste | 1000 |
| Personen je Liste | 100 |

Die Werte stehen in [src/config.js](../src/config.js) und in den Diensten unter [src/services](../src/services). Die Zähler liegen im Arbeitsspeicher und beginnen nach einem Neustart bei null.

## Zertifikate der Datenbankverbindung

Beim ersten Start erzeugt der Dienst `certs` eine eigene CA und ein Serverzertifikat, gültig für 10 Jahre. So erneuerst du sie, die Daten bleiben dabei erhalten:

```sh
docker compose down
docker volume rm ezchecklist_db_certs
docker compose up -d
```

# Backup und Wiederherstellung

Zu sichern sind die **Datenbank** und die Datei **`.env`**. Alles andere liegt im Repository.

## Backup erstellen

```sh
./scripts/backup.sh
```

Das Skript schreibt einen komprimierten Dump nach `backups/`, prüft ihn auf Vollständigkeit und behält die neuesten 14. Die App läuft dabei weiter.

| Variable | Standard | Bedeutung |
|---|---|---|
| `BACKUP_DIR` | `backups` | Zielordner |
| `BACKUP_KEEP` | `14` | Anzahl der Dumps, die behalten werden |

Täglich um 3:15 Uhr per `crontab -e`:

```
15 3 * * * cd /pfad/zu/ezchecklist && ./scripts/backup.sh >> backup.log 2>&1
```

Dumps enthalten alle Listen, Passwort-Hashes und Freigabelinks. Bewahre sie geschützt auf und kopiere sie regelmäßig **auf ein anderes Gerät**, denn ein Backup auf derselben Festplatte hilft nicht bei deren Ausfall.

## Wiederherstellen

```sh
./scripts/restore.sh backups/ezchecklist-2026-12-29_031500.sql.gz
```

Das Skript fragt nach, sichert den aktuellen Stand, ersetzt dann alle Daten und startet die App neu. Unvollständige Dateien lehnt es ab. Backups älterer Versionen werden beim Start automatisch aktualisiert.

Schlägt das Einspielen fehl, bleibt die App gestoppt. Der vorherige Stand liegt als neueste Datei in `backups/` und lässt sich auf demselben Weg zurückholen.

## Umzug auf einen neuen Server

1. Auf dem alten Server `./scripts/backup.sh` ausführen.
2. Repository auf dem neuen Server klonen, `.env` und den Dump hineinkopieren.
3. `docker compose up -d --build`
4. `./scripts/restore.sh <dump>`

Ohne die alte `.env` erzeugt `./scripts/setup.sh` eine neue. Die Daten sind dann trotzdem vollständig, nur müssen sich alle neu anmelden.

## Wiederherstellung üben

Ein Backup ist erst dann eines, wenn die Wiederherstellung funktioniert. `./test/docker-smoke.sh` spielt den gesamten Ablauf in einer getrennten Umgebung durch, ohne deine Installation zu berühren.

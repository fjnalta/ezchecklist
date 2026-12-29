# Backup and restore

Back up the **database** and the file **`.env`**. Everything else is in the repository.

## Create a backup

```sh
./scripts/backup.sh
```

The script writes a compressed dump to `backups/`, checks that it is complete and keeps the newest 14. The app keeps running in the meantime.

| Variable | Default | Meaning |
|---|---|---|
| `BACKUP_DIR` | `backups` | Target folder |
| `BACKUP_KEEP` | `14` | Number of dumps to keep |

Daily at 3:15 am via `crontab -e`:

```
15 3 * * * cd /path/to/ezchecklist && ./scripts/backup.sh >> backup.log 2>&1
```

Dumps contain all lists, password hashes and share links. Store them in a protected place and regularly copy them **to another device**, because a backup on the same disk does not help when that disk fails.

## Restore

```sh
./scripts/restore.sh backups/ezchecklist-2026-12-29_031500.sql.gz
```

The script asks for confirmation, backs up the current state, then replaces all data and restarts the app. It refuses incomplete files. Backups of older versions are upgraded automatically on startup.

If the import fails, the app stays stopped. The previous state is the newest file in `backups/` and can be restored in the same way.

## Move to a new server

1. Run `./scripts/backup.sh` on the old server.
2. Clone the repository on the new server, then copy `.env` and the dump into it.
3. `docker compose up -d --build`
4. `./scripts/restore.sh <dump>`

Without the old `.env`, `./scripts/setup.sh` creates a new one. The data is still complete, but everybody has to sign in again.

## Practice restoring

A backup only counts once restoring it works. `./test/docker-smoke.sh` runs through the entire process in a separate environment without touching your installation.

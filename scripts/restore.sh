#!/bin/bash
# Replaces the database with a dump made by backup.sh. The current state is
# saved first. Usage: scripts/restore.sh <file.sql.gz> [--yes]
set -euo pipefail

file=$(realpath "${1:?Aufruf: scripts/restore.sh <datei.sql.gz> [--yes]}")
cd "$(dirname "$0")/.."

if ! gzip -dc "$file" | tail -n 1 | grep -q 'Dump completed'; then
    echo "$file ist kein vollständiges Backup." >&2
    exit 1
fi
if [ "${2:-}" != "--yes" ]; then
    read -r -p "Alle aktuellen Daten werden durch $(basename "$file") ersetzt. Fortfahren? [j/N] " answer
    [[ $answer == [jJ] ]] || exit 1
fi

docker compose up -d --wait db
echo "Sichere zuerst den aktuellen Stand ..."
# Keep everything here, otherwise the dump that is being restored could be rotated away.
BACKUP_KEEP=1000000 ./scripts/backup.sh

docker compose stop app
docker compose exec -T db sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql -u "$MYSQL_USER" \
    -e "DROP DATABASE \`$MYSQL_DATABASE\`; CREATE DATABASE \`$MYSQL_DATABASE\`;"'
gzip -dc "$file" | docker compose exec -T db sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql -u "$MYSQL_USER" "$MYSQL_DATABASE"'

# Dumps of older versions are migrated when the app starts.
docker compose up -d --wait app
echo "Wiederherstellung abgeschlossen."

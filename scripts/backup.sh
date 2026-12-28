#!/bin/bash
# Writes a compressed database dump to backups/ (or $BACKUP_DIR) while the app
# keeps running. Only the newest $BACKUP_KEEP dumps (default 14) are kept.
set -euo pipefail
cd "$(dirname "$0")/.."

dir=${BACKUP_DIR:-backups}
keep=${BACKUP_KEEP:-14}
file="$dir/ezchecklist-$(date +%Y-%m-%d_%H%M%S).sql.gz"
umask 077
mkdir -p "$dir"
trap 'rm -f "$file.part"' EXIT

docker compose exec -T db sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" exec mysqldump -u "$MYSQL_USER" \
    --single-transaction --no-tablespaces --set-gtid-purged=OFF --skip-masking-policies "$MYSQL_DATABASE"' | gzip > "$file.part"

# mysqldump writes this line at the very end, so its absence means the dump is incomplete.
if ! gzip -dc "$file.part" | tail -n 1 | grep -q 'Dump completed'; then
    echo "Backup unvollständig, abgebrochen." >&2
    exit 1
fi
mv "$file.part" "$file"
echo "Backup geschrieben: $file"

find "$dir" -maxdepth 1 -name 'ezchecklist-*.sql.gz' | sort -r | tail -n +"$((keep + 1))" | while read -r old; do
    rm -- "$old"
    echo "Altes Backup gelöscht: $old"
done

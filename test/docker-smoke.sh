#!/bin/bash
# Acceptance test of the Docker setup: installation, restart, update, backup and
# restore. Runs in a temporary copy with its own project name and port and never
# touches an existing installation. Usage: test/docker-smoke.sh
set -euo pipefail
cd "$(dirname "$0")/.."

work=$(mktemp -d)
git ls-files -co --exclude-standard -z | xargs -0 cp --parents -t "$work"
cd "$work"
export COMPOSE_PROJECT_NAME="ezchecklist-smoke-$$" APP_PORT=${SMOKE_PORT:-38080} APP_BIND=127.0.0.1
base="http://127.0.0.1:$APP_PORT"
jar="$work/cookies"

cleanup() {
    status=$?
    [ $status -eq 0 ] || docker compose logs --tail 40 || true
    docker compose down -v --rmi local >/dev/null 2>&1 || true
    rm -rf "$work"
    exit $status
}
trap cleanup EXIT
step() { echo "--- $*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
request() { curl -fsS -b "$jar" -c "$jar" -H 'X-Requested-With: ezChecklist' -H 'Content-Type: application/json' "$@"; }
sql() { docker compose exec -T db sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -N -u "$MYSQL_USER" "$MYSQL_DATABASE"'; }

step "Compose refuses to start without secrets"
docker compose config >/dev/null 2>&1 && fail "started without .env"
./scripts/setup.sh
[ "$(stat -c %a .env)" = 600 ] || fail ".env is readable for others"
before=$(cat .env); ./scripts/setup.sh >/dev/null; [ "$before" = "$(cat .env)" ] || fail ".env was overwritten"

step "Fresh installation"
docker compose up -d --build --wait --quiet-pull
curl -fsS "$base/healthz" | grep -q '"ok"' || fail "health check"

step "The database only accepts encrypted connections and is not published"
docker compose exec -T db sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -h 127.0.0.1 -u "$MYSQL_USER" --ssl-mode=DISABLED -e "SELECT 1"' >/dev/null 2>&1 && fail "unencrypted access possible"
[ -z "$(docker compose port db 3306 2>/dev/null | grep -v ':0$' || true)" ] || fail "database port is published"
docker compose exec -T app sh -c 'cat /certs/server-key.pem' >/dev/null 2>&1 && fail "app can read the private key of the database"
[ "$(docker compose exec -T app id -u)" != 0 ] || fail "app runs as root"

step "Create data"
echo "INSERT INTO users (id, username, password_hash, created_at) VALUES (UUID(), 'smoke', 'x', NOW())" | sql
password=$(docker compose exec -T app node src/cli/reset-password.js smoke | sed -n 's/^Neues Passwort.*: //p')
login() { request -X POST "$base/api/auth/login" -d "{\"username\":\"smoke\",\"password\":\"$password\"}" >/dev/null; }
login
request -X POST "$base/api/lists" -d '{"name":"Bleibt erhalten"}' >/dev/null
check() { request "$base/api/lists" | grep -q 'Bleibt erhalten' || fail "$1"; }
check "list missing"

step "Grant administrator rights"
request "$base/api/admin/users" >/dev/null 2>&1 && fail "administration is open to everybody"
docker compose exec -T app node src/cli/set-admin.js smoke
request "$base/api/admin/users" | grep -q '"username":"smoke"' || fail "administration not accessible"

step "Session and data survive restarts"
docker compose restart >/dev/null 2>&1
docker compose up -d --wait
check "after restart"

step "Data survives an update with new containers, first login after a database restart works"
docker compose down
docker compose up -d --build --force-recreate --wait
check "after recreating the containers"
rm "$jar"; login; check "after a new login"

step "The app is restarted after a crash"
app=$(docker compose ps -q app)
docker compose exec -T app sh -c 'kill -9 $(pgrep -x node)' || true
for _ in $(seq 30); do
    [ "$(docker inspect -f '{{.RestartCount}}' "$app")" -ge 1 ] && curl -fsS "$base/healthz" >/dev/null 2>&1 && break
    sleep 1
done
[ "$(docker inspect -f '{{.RestartCount}}' "$app")" -ge 1 ] || fail "app was not restarted"
check "after crash"

step "Backup and restore"
./scripts/backup.sh 2>backup.err
[ ! -s backup.err ] || { cat backup.err; fail "backup reported errors"; }
backup=$(ls backups/*.sql.gz)
echo "DELETE FROM lists" | sql
request "$base/api/lists" | grep -q 'Bleibt erhalten' && fail "delete did not work"
sleep 1
./scripts/restore.sh "$backup" --yes
check "after restore"
[ "$(ls backups | wc -l)" = 2 ] || fail "state before the restore was not saved"
echo kaputt | gzip > broken.sql.gz
./scripts/restore.sh broken.sql.gz --yes 2>/dev/null && fail "accepted a broken backup"
check "after refusing a broken backup"

step "Stops cleanly"
docker compose stop app
[ "$(docker inspect -f '{{.State.ExitCode}}' "$(docker compose ps -aq app)")" = 0 ] || fail "exit code"

echo "OK"

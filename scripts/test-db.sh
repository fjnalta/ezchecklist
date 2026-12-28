#!/bin/sh
# Starts a disposable MySQL server for "npm test" (port 33306, no persistent data).
set -eu
docker rm -f ezchecklist-testdb >/dev/null 2>&1 || true
docker run -d --rm --name ezchecklist-testdb -p 127.0.0.1:33306:3306 --tmpfs /var/lib/mysql \
    -e MYSQL_ROOT_PASSWORD=testroot -e MYSQL_DATABASE=ezchecklist_test \
    -e MYSQL_USER=ezc -e MYSQL_PASSWORD=testpw mysql:9.7 >/dev/null
until docker exec -e MYSQL_PWD=testpw ezchecklist-testdb mysql -h 127.0.0.1 -u ezc -e 'SELECT 1' >/dev/null 2>&1; do sleep 1; done
echo "Test-Datenbank läuft auf 127.0.0.1:33306"

#!/bin/sh
# Creates .env with random secrets. An existing .env is never changed.
set -eu
cd "$(dirname "$0")/.."

if [ -e .env ]; then
    echo ".env ist bereits vorhanden und bleibt unverändert."
    exit 0
fi

secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

umask 077
sed -e "s/^SESSION_SECRET=.*/SESSION_SECRET=$(secret)/" \
    -e "s/^DB_PASSWORD=.*/DB_PASSWORD=$(secret)/" \
    -e "s/^DB_ROOT_PASSWORD=.*/DB_ROOT_PASSWORD=$(secret)/" \
    .env.example > .env.tmp
mv .env.tmp .env
echo ".env wurde mit zufälligen Zugangsdaten angelegt."
echo "Trage bei Bedarf APP_URL und TRUST_PROXY ein und starte dann: docker compose up -d --build"

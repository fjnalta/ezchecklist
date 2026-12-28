#!/bin/sh
# Creates a private CA and a server certificate for the connection between app
# and database. Runs once; existing certificates are kept.
set -eu
dir=/certs

if [ ! -s "$dir/server-cert.pem" ]; then
    tmp=$(mktemp -d)
    cd "$tmp"
    openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj "/CN=ezChecklist Database CA" \
        -keyout ca-key.pem -out ca.pem
    openssl req -newkey rsa:3072 -nodes -subj "/CN=db" -keyout server-key.pem -out server.csr
    printf 'subjectAltName=DNS:db,DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' > ext.cnf
    openssl x509 -req -in server.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -days 3650 \
        -extfile ext.cnf -out server-cert.pem
    # The CA key is thrown away, so nobody can ever issue another certificate.
    cp ca.pem server-key.pem "$dir/"
    cp server-cert.pem "$dir/"
    rm -rf "$tmp"
fi

chown mysql:mysql "$dir/server-key.pem"
chmod 600 "$dir/server-key.pem"
chmod 644 "$dir/ca.pem" "$dir/server-cert.pem"

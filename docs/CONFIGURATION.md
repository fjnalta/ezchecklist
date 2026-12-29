# Configuration

All settings are in `.env` next to `docker-compose.yml`. Changes take effect after `docker compose up -d`. If a required value is missing or a value is invalid, the app does not start and logs the reason.

`.env` contains credentials. It is excluded from Git and belongs in your [backup](BACKUP.md).

## Address

| Variable | Default | Meaning |
|---|---|---|
| `APP_URL` | empty | Public address, e.g. `https://checklist.ezlife.eu`. Used for the CSRF check if the proxy changes the `Host` header. |
| `APP_PORT` | `3000` | Port on the server |
| `APP_BIND` | `0.0.0.0` | Network address on the server. With a proxy on the same machine `127.0.0.1`. |
| `TRUST_PROXY` | empty | Number of reverse proxies in front of the app, usually `1`, or a comma-separated list of their addresses. Leave empty without a proxy, otherwise clients can forge their IP address. This is why `true` is refused. |

## Accounts

| Variable | Default | Meaning |
|---|---|---|
| `REGISTRATION_ENABLED` | `true` | `false` prevents new registrations. |
| `SESSION_TTL_DAYS` | `180` | Days without use after which a device is signed out (1 to 400). Every use extends the period. |
| `SESSION_SECRET` | required | At least 32 characters, signs the cookies. Changing it signs out all devices. |

## Database

| Variable | Default | Meaning |
|---|---|---|
| `DB_PASSWORD` | required | Password of the app |
| `DB_ROOT_PASSWORD` | required | Password of the MySQL administrator |
| `DB_NAME` | `ezchecklist` | Name of the database |
| `DB_USER` | `ezchecklist` | Database user of the app |
| `DB_POOL_SIZE` | `10` | Simultaneous connections |

MySQL only applies these values while the volume is empty. To change the password later:

```sh
docker compose exec db sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -u root'
mysql> ALTER USER 'ezchecklist'@'%' IDENTIFIED BY 'new-password';
```

Then update `DB_PASSWORD` in `.env` and run `docker compose up -d`.

## Running without Docker

In addition to the variables above:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port of the app |
| `DB_HOST` | `127.0.0.1` | Address of the database |
| `DB_PORT` | `3306` | Port of the database |
| `DB_SSL` | `verify-ca` | `verify-ca` encrypts and checks the server certificate against `DB_SSL_CA`. `local` encrypts without checking and is only allowed for `localhost`. |
| `DB_SSL_CA` | required for `verify-ca` | Path to the CA certificate. MySQL creates one as `ca.pem` in its data directory. |

## Fixed limits

| Area | Limit |
|---|---|
| Requests per IP address | 900 per minute |
| Failed sign-ins | 10 in 15 minutes per IP address and user, 50 in 15 minutes per IP address, 100 per hour per user |
| Registrations per IP address | 10 per hour |
| CAPTCHAs per IP address | 60 in 10 minutes; each valid for 10 minutes and 5 attempts |
| Lists per user | 500 |
| Items per list | 1000 |
| Groups per list | 50 |
| People per list | 100 |

The values are defined in [src/config.js](../src/config.js) and in the services under [src/services](../src/services). The counters are kept in memory and start at zero after a restart.

## Certificates of the database connection

On the first start, the `certs` service creates its own CA and a server certificate, valid for 10 years. To renew them while keeping the data:

```sh
docker compose down
docker volume rm ezchecklist_db_certs
docker compose up -d
```

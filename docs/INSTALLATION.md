# Installation

## 1. Requirements

- Linux server with a 64-bit processor (x86_64 or ARM64, e.g. Raspberry Pi 4/5) and about 1 GB of free memory
- [Docker Engine](https://docs.docker.com/engine/install/) with the Compose plugin (`docker compose version`)
- For the iPhone app and offline use: a domain and HTTPS

Your user must be allowed to use Docker: `sudo usermod -aG docker $USER`, then sign in again. Note that the `docker` group effectively has root privileges. Alternatively, prefix the commands with `sudo`.

## 2. Download and set up

```sh
git clone https://github.com/fjnalta/ezchecklist.git
cd ezchecklist
./scripts/setup.sh
```

`setup.sh` creates the file `.env` with random credentials. An existing `.env` is left unchanged.

> **Do not change the database passwords in `.env` after the first start.** MySQL only applies them on the very first start ([changing the password later](CONFIGURATION.md#database)).

## 3. Start

```sh
docker compose up -d --build
docker compose ps
```

The first start creates certificates, database and tables, which takes up to a minute. Once `app` and `db` are shown as `healthy`, open `http://<server>:3000` and register your account. Then make it an administrator:

```sh
docker compose exec app node src/cli/set-admin.js <username>
```

After reloading the page, "Verwaltung" (administration) appears at the top, on phones as a shield icon.

If nobody else should be able to register after that, set `REGISTRATION_ENABLED=false` in `.env` and run `docker compose up -d`. Administrators can still create accounts in the administration area.

## 4. Set up HTTPS

Browsers only allow service workers, and therefore app installation and offline use, over HTTPS. The app itself speaks HTTP; a reverse proxy takes care of the certificate.

1. DNS: point `checklist.ezlife.eu` to your internet connection and forward ports 80 and 443 to the server in your router.
2. In `.env`:

   ```ini
   APP_URL=https://checklist.ezlife.eu
   TRUST_PROXY=1
   APP_BIND=127.0.0.1
   ```

   `APP_BIND=127.0.0.1` applies if the proxy runs on the same machine. Then run `docker compose up -d`.
3. Set up the proxy.

**nginx** (certificate e.g. with `certbot certonly --nginx -d checklist.ezlife.eu`):

```sh
sudo cp docker/nginx.proxy.example.conf /etc/nginx/ezchecklist-proxy.conf
sudo cp docker/nginx.example.conf /etc/nginx/conf.d/ezchecklist.conf
sudo nginx -t && sudo systemctl reload nginx
```

`http2 on;` requires nginx 1.25.1. For older versions, write `listen 443 ssl http2;` instead.

**Caddy** (obtains the certificate by itself):

```
checklist.ezlife.eu {
    reverse_proxy 127.0.0.1:3000
}
```

Other proxies must set `X-Forwarded-For` and `X-Forwarded-Proto` and must not buffer `text/event-stream`.

## 5. Install on an iPhone

1. Open the page in **Safari**
2. Tap the share icon, then "Add to Home Screen" and "Add"
3. Open the app from the home screen and sign in once

iOS keeps the data of the app separate from Safari, which is why this one sign-in is needed. After that you stay signed in.

iOS always opens share links in the browser, not in the installed app.

## 6. Update

```sh
./scripts/backup.sh
git pull
docker compose up -d --build
```

The app applies database changes by itself on startup, existing data is kept. Apps that are currently open offer to update to the new version.

Within MySQL 9.7, running `docker compose pull db certs` before `up` fetches the latest bug fixes. Switching to a different major version of MySQL cannot be undone, so always create a backup first.

## 7. Operation

| Task | Command |
|---|---|
| View the log | `docker compose logs -f app` |
| Restart | `docker compose restart app` |
| Stop, keeping the data | `docker compose down` |
| Grant administrator rights | `docker compose exec app node src/cli/set-admin.js <username>` |
| Revoke administrator rights | `docker compose exec app node src/cli/set-admin.js <username> --revoke` |
| Reset a password | `docker compose exec app node src/cli/reset-password.js <username>` |
| Backup | `./scripts/backup.sh` ([details](BACKUP.md)) |

> `docker compose down -v` deletes the database **permanently**.

## 8. Administration

| Area | What administrators can do |
|---|---|
| "Benutzer" (users) | Search, create, lock and unlock, reset the password, grant and revoke administrator rights, delete |
| "Listen" (lists) | Search, open, edit, share and delete all lists, including private ones |

- **Locking** signs out all devices and prevents signing in. The lists remain, also for invited people and through share links.
- **Deleting** permanently removes the account and all of its own lists, also for everybody they are shared with.
- **New passwords** are generated randomly by the server and shown exactly once.
- Your own account cannot be changed here. This way at least one administrator always remains.
- Changes to accounts are logged: `docker compose logs app | grep Verwaltung`

> Administrators can read private lists. Make sure other users know this.

## Troubleshooting

Messages appear in German in the app and in the log.

| Problem | Cause and solution |
|---|---|
| `Bitte zuerst ./scripts/setup.sh ausfuehren` (run `setup.sh` first) | `.env` is missing or incomplete. |
| App does not start, `ER_ACCESS_DENIED_ERROR` in the log | `DB_PASSWORD` was changed after the first start ([solution](CONFIGURATION.md#database)). |
| "Die Anfrage wurde aus Sicherheitsgründen abgelehnt" (request refused for security reasons) | `APP_URL` does not match the address in the browser. |
| The log reports that `TRUST_PROXY` is missing | Set `TRUST_PROXY=1` behind a proxy, otherwise all users share one rate limit. |
| Signed out after switching from `http://` to `https://` | Intended, both have separate cookies. Sign in once more. |
| "Add to Home Screen" only opens a bookmark, no offline use | The page is opened over `http://`. Set up HTTPS. |
| Changes by others arrive late | The proxy is buffering, see section 4. |

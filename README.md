<p align="center"><img src="public/img/logo.svg" alt="" width="140"></p>

# ezChecklist

Shared checklists and shopping lists, live on all devices. Self-hosted and installable as an app on iPhone, Android and desktop. The user interface is in German.

- **Lists** can be private, shared with individual people (read or edit) or open to everybody with a link
- **Groups** structure the items; both can be put in any order, items by dragging them
- **Live**: changes show up immediately for everybody else, items show who checked them off or reset them and when
- **Offline**: the app starts without a network; changes are stored and sent later. Conflicts are shown instead of overwritten
- **Administration**: create, lock and delete accounts, reset passwords, edit all lists
- **Stay signed in**, even after restarting the browser or the server
- Light and dark mode in the design of the ezlife family

Node.js, Express, MySQL 9.7 and HTML/CSS/JavaScript without a framework or build step.

## Quick start

Requirement: Docker with the Compose plugin.

```sh
git clone https://github.com/fjnalta/ezchecklist.git
cd ezchecklist
./scripts/setup.sh              # creates .env with random credentials
docker compose up -d --build
```

ezChecklist now runs at `http://<server>:3000`. Register your account and make it an administrator:

```sh
docker compose exec app node src/cli/set-admin.js <username>
```

> Browsers only allow installation on the home screen and offline use over **HTTPS**. The [installation guide](docs/INSTALLATION.md#4-set-up-https) describes the setup with a reverse proxy.

## Documentation

| Document | Contents |
|---|---|
| [INSTALLATION](docs/INSTALLATION.md) | Installation, HTTPS, iPhone, updates, troubleshooting |
| [CONFIGURATION](docs/CONFIGURATION.md) | All environment variables |
| [BACKUP](docs/BACKUP.md) | Backup and restore |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Structure, decisions, security concept |
| [DATABASE](docs/DATABASE.md) | Tables and migrations |
| [API](docs/API.md) | HTTP interface |
| [CHANGELOG](CHANGELOG.md) | Changes per version |

## Development

Requires Node.js 24 or later, and Docker for the database.

```sh
npm ci --ignore-scripts
./scripts/test-db.sh            # disposable MySQL on port 33306
npm test                        # API, database, client logic, PWA
npm run test:e2e                # real browser (Chromium)
./test/docker-smoke.sh          # installation, update, crash, backup in Docker
```

Run the app locally against the test database:

```sh
SESSION_SECRET=for-development-only-1234567890-abc DB_PORT=33306 DB_USER=ezc \
DB_PASSWORD=testpw DB_NAME=ezchecklist_test DB_SSL=local npm start
```

The tests empty the database, whose name must contain `test`. `CHROMIUM_PATH` selects a different browser. GitHub Actions runs all tests on every push.

## License

[MIT](LICENSE). The Nunito font is licensed under the [SIL Open Font License](public/fonts/LICENSE.txt).

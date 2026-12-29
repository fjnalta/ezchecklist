'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const { HttpError } = require('./errors');
const { MySqlSessionStore } = require('./sessionStore');
const { securityHeaders, sessions, csrfGuard, limiters } = require('./security');
const { RealtimeHub } = require('./realtime');
const { CaptchaService } = require('./services/captcha');
const { UserService } = require('./services/users');
const { ListService } = require('./services/lists');
const { ItemService } = require('./services/items');
const { GroupService } = require('./services/groups');
const { AdminService } = require('./services/admin');
const { authRoutes, loadUser } = require('./routes/auth');
const { listRoutes, sharedRoutes } = require('./routes/lists');
const { adminRoutes } = require('./routes/admin');
const { eventRoutes } = require('./routes/events');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
// Addresses used by the UI (see public/js/app.js)
const PAGES = [/^\/$/, /^\/(login|register|settings)$/, /^\/admin(\/lists)?$/, /^\/lists\/[^/]+$/, /^\/s\/[^/]+$/];

/** All UI files; their combined hash is the version of the service worker. */
function collectAssets(dir = PUBLIC_DIR) {
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
        .sort();
    const hash = crypto.createHash('sha256');
    for (const f of files) hash.update(f).update(fs.readFileSync(path.join(dir, f)));
    const precache = files.filter((f) => f !== 'sw.js' && f !== 'index.html' && !/\.(txt|md)$/.test(f));
    return { version: hash.digest('hex').slice(0, 12), urls: ['/', ...precache.map((f) => `/${f}`)] };
}

function createApp({ config, pool, log = console, captchaText }) {
    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', config.trustProxy);
    app.set('query parser', 'simple');

    const hub = new RealtimeHub(pool, { log });
    const store = new MySqlSessionStore(pool);
    const captcha = new CaptchaService(pool, { secret: config.sessionSecret, ttlMs: config.captchaTtlMs, generateText: captchaText });
    const users = new UserService(pool, captcha);
    const lists = new ListService(pool, hub);
    const items = new ItemService(pool, hub);
    const groups = new GroupService(pool, hub);
    const admin = new AdminService(pool, { users, store, hub, log });
    const limit = limiters(config.limits);

    if (!config.trustProxy) {
        let warned = false;
        app.use((req, res, next) => {
            if (!warned && req.get('X-Forwarded-Proto')) {
                warned = true;
                log.warn('Hinweis: Die App läuft offenbar hinter einem Reverse Proxy, aber TRUST_PROXY ist nicht gesetzt. '
                    + 'Bitte TRUST_PROXY=1 setzen, sonst fehlen sichere Cookies und alle Benutzer teilen sich ein Rate-Limit.');
            }
            next();
        });
    }

    app.use(securityHeaders());

    app.get('/healthz', async (req, res) => {
        try {
            await pool.query('SELECT 1');
            res.json({ status: 'ok' });
        } catch {
            res.status(503).json({ status: 'error' });
        }
    });

    // --- API ---
    const api = express.Router();
    api.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });
    api.use(limit.api);
    api.use(csrfGuard(config));
    api.use(express.json({ limit: '32kb' }));
    api.use(sessions({ createStore: () => new MySqlSessionStore(pool), secret: config.sessionSecret, ttlMs: config.sessionTtlMs }));
    api.use(loadUser(users));
    api.use(authRoutes({ users, captcha, store, hub, limit, config }));
    api.use('/lists', listRoutes({ lists, items, groups, limit }));
    api.use('/shared', sharedRoutes({ lists, items, groups }));
    api.use('/admin', adminRoutes({ admin }));
    api.use('/events', eventRoutes({ pool, hub, config }));
    api.use((req, res, next) => next(new HttpError(404, 'NOT_FOUND', 'Diese Adresse gibt es nicht.')));
    app.use('/api', api);

    // --- UI ---
    const assets = collectAssets();
    const serviceWorker = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8')
        .replace("'__VERSION__'", JSON.stringify(assets.version))
        .replace("['__ASSETS__']", JSON.stringify(assets.urls));
    app.get('/sw.js', (req, res) => {
        res.set('Cache-Control', 'no-cache').type('text/javascript').send(serviceWorker);
    });
    app.use(express.static(PUBLIC_DIR, { index: false, cacheControl: false, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
    app.get('/{*path}', (req, res) => {
        const known = PAGES.some((p) => p.test(req.path));
        res.status(known ? 200 : 404).set('Cache-Control', 'no-cache').sendFile('index.html', { root: PUBLIC_DIR, cacheControl: false });
    });

    app.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        let e = err;
        if (!(e instanceof HttpError)) {
            if (err.type === 'entity.too.large') e = new HttpError(413, 'TOO_LARGE', 'Die Anfrage ist zu groß.');
            else if (err.status >= 400 && err.status < 500) e = new HttpError(err.status, 'INVALID_BODY', 'Ungültige Anfrage.');
            else {
                // Details go to the server log only, with share links masked
                log.error(`${req.method} ${req.path.replace(/\/(shared|s)\/[^/]+/, '/$1/***')} fehlgeschlagen:`, err);
                e = new HttpError(500, 'INTERNAL', 'Da ist etwas schiefgelaufen. Bitte versuche es noch einmal.');
            }
        }
        res.status(e.status).json({ error: { code: e.code, message: e.message, ...e.details } });
    });

    async function cleanup() {
        await pool.execute('DELETE FROM sessions WHERE expires_at < UTC_TIMESTAMP(3)');
        await pool.execute('DELETE FROM captchas WHERE expires_at < UTC_TIMESTAMP(3)');
    }

    return { app, hub, cleanup };
}

module.exports = { createApp, collectAssets };

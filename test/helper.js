'use strict';

const http = require('node:http');
const { randomUUID } = require('node:crypto');
const mysql = require('mysql2/promise');
const { loadConfig } = require('../src/config');
const { createPool, connectionOptions } = require('../src/db');
const { migrate } = require('../src/migrate');
const { createApp } = require('../src/app');

const env = {
    SESSION_SECRET: 'test-secret-test-secret-test-secret-1234',
    DB_HOST: process.env.TEST_DB_HOST || '127.0.0.1',
    DB_PORT: process.env.TEST_DB_PORT || '33306',
    DB_USER: process.env.TEST_DB_USER || 'ezc',
    DB_PASSWORD: process.env.TEST_DB_PASSWORD || 'testpw',
    DB_SSL: 'local',
    DB_NAME: process.env.TEST_DB_NAME || 'ezchecklist_test',
};
if (!/test/.test(env.DB_NAME)) throw new Error('Refusing to run: the test database name must contain "test".');

const CAPTCHA = 'ABCDE';
const PASSWORD = 'correct horse 42';
const silent = { info() {}, warn() {}, error() {} };

/** Drops every table so that each test file starts with a fresh installation. */
async function resetDatabase(options = {}) {
    const { db } = loadConfig(env);
    const conn = await mysql.createConnection({ ...connectionOptions(db), multipleStatements: true });
    await conn.query(`SET FOREIGN_KEY_CHECKS = 0;
        DROP TABLE IF EXISTS list_permissions, list_items, list_groups, lists, sessions, captchas, users, schema_migrations;
        SET FOREIGN_KEY_CHECKS = 1;`);
    await conn.end();
    await migrate(db, { log: silent, ...options });
}

/** Starts the real app on a random port. */
async function startApp({ env: extraEnv = {}, limits = {}, captchaTtlMs, log = silent, port = 0 } = {}) {
    const config = loadConfig({ ...env, ...extraEnv });
    Object.assign(config.limits, { api: 1e6, captcha: 1e6, register: 1e6, loginPerIp: 1e6, loginPerIpAndUser: 1e6, loginPerUser: 1e6, invite: 1e6 }, limits);
    if (captchaTtlMs) config.captchaTtlMs = captchaTtlMs;
    const pool = createPool(config.db);
    const { app, hub, cleanup } = createApp({ config, pool, log, captchaText: () => CAPTCHA });
    const server = await new Promise((resolve) => {
        const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
    return {
        config, pool, hub, cleanup,
        port: server.address().port,
        client: (opts) => new Client(server.address().port, opts),
        async stop() {
            hub.close();
            server.closeAllConnections();
            await new Promise((resolve) => { server.close(resolve); });
            await pool.end();
        },
    };
}

/** Minimal browser stand-in with a cookie jar that honours the Secure attribute. */
class Client {
    constructor(port, { https = false, jar = new Map() } = {}) {
        this.port = port;
        this.https = https; // simulates a TLS-terminating reverse proxy
        this.jar = jar;
        this.lastSetCookie = [];
    }

    cookieHeader() {
        return [...this.jar].filter(([, c]) => this.https || !c.secure).map(([name, c]) => `${name}=${c.value}`).join('; ');
    }

    headers(extra = {}) {
        const h = { 'X-Requested-With': 'ezChecklist', ...extra };
        if (this.https) h['X-Forwarded-Proto'] = 'https';
        const cookie = this.cookieHeader();
        if (cookie) h.Cookie = cookie;
        return h;
    }

    storeCookies(setCookies = []) {
        this.lastSetCookie = setCookies;
        for (const line of setCookies) {
            const [pair, ...attrs] = line.split(';').map((s) => s.trim());
            const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
            const secure = attrs.some((a) => /^secure$/i.test(a));
            if (secure && !this.https) continue; // browsers reject this
            const expires = attrs.find((a) => /^expires=/i.test(a));
            if (expires && new Date(expires.slice(8)) < new Date()) this.jar.delete(name);
            else this.jar.set(name, { value, secure });
        }
    }

    request(method, path, body, headers = {}) {
        const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
        return new Promise((resolve, reject) => {
            const req = http.request({
                host: '127.0.0.1', port: this.port, method, path,
                headers: this.headers({ ...(payload === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }), ...headers }),
            }, (res) => {
                let text = '';
                res.setEncoding('utf8');
                res.on('data', (d) => { text += d; });
                res.on('end', () => {
                    this.storeCookies(res.headers['set-cookie']);
                    let json = null;
                    try { json = JSON.parse(text); } catch { /* not JSON */ }
                    resolve({ status: res.statusCode, headers: res.headers, text, body: json });
                });
            });
            req.on('error', reject);
            req.end(payload);
        });
    }

    get(path, headers) { return this.request('GET', path, undefined, headers); }
    post(path, body = {}, headers) { return this.request('POST', path, body, headers); }
    patch(path, body, headers) { return this.request('PATCH', path, body, headers); }
    delete(path, headers) { return this.request('DELETE', path, undefined, headers); }

    async register(username, password = PASSWORD) {
        const captcha = await this.get('/api/captcha');
        return this.post('/api/auth/register', { username, password, captchaId: captcha.body.id, captchaAnswer: CAPTCHA });
    }

    async createList(name, visibility = 'private', extra = {}) {
        const res = await this.post('/api/lists', { name, visibility, ...extra });
        if (res.status !== 201) throw new Error(`createList: ${res.status} ${res.text}`);
        return res.body.list;
    }

    async addItem(base, name, quantity) {
        const res = await this.post(`${base}/items`, { id: randomUUID(), name, quantity });
        if (res.status !== 201) throw new Error(`addItem: ${res.status} ${res.text}`);
        return res.body.item;
    }

    /** Opens the event stream and collects the events it delivers. */
    async events(query = '') {
        const events = [];
        const waiters = [];
        let closed = false;
        const { req, res } = await new Promise((resolve, reject) => {
            const r = http.get({ host: '127.0.0.1', port: this.port, path: `/api/events${query}`, headers: this.headers(), agent: false },
                (response) => resolve({ req: r, res: response }));
            r.on('error', (err) => { closed = true; reject(err); });
        });
        res.setEncoding('utf8');
        let buffer = '';
        const check = () => waiters.splice(0).forEach((w) => w());
        res.on('data', (d) => {
            buffer += d;
            let end;
            while ((end = buffer.indexOf('\n\n')) >= 0) {
                const block = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                const event = /^event: (.*)$/m.exec(block)?.[1];
                const data = /^data: (.*)$/m.exec(block)?.[1];
                if (event) events.push({ event, data: JSON.parse(data) });
            }
            check();
        });
        res.on('close', () => { closed = true; check(); });
        res.on('error', () => {});
        const waitFor = async (predicate, timeout = 3000) => {
            const deadline = Date.now() + timeout;
            while (Date.now() < deadline) {
                const hit = predicate({ events, closed });
                if (hit) return hit;
                await new Promise((resolve) => { waiters.push(resolve); setTimeout(resolve, 50); });
            }
            throw new Error(`Timed out waiting for event, got ${JSON.stringify(events)}`);
        };
        return {
            status: res.statusCode,
            events,
            list: (id, afterIndex = 0) => waitFor(({ events: e }) => e.slice(afterIndex).find((x) => x.event === 'list' && x.data.id === id)),
            closed: () => waitFor(({ closed: c }) => c),
            close: () => req.destroy(),
        };
    }
}

module.exports = { env, resetDatabase, startApp, silent, CAPTCHA, PASSWORD, randomUUID };

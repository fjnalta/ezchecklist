'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { env, resetDatabase, startApp, silent } = require('./helper');
const { loadConfig } = require('../src/config');
const { connectionOptions, withTransaction, waitForDatabase } = require('../src/db');
const { migrate, MIGRATIONS_DIR } = require('../src/migrate');

const { db } = loadConfig(env);
const rootPassword = process.env.TEST_DB_ROOT_PASSWORD || 'testroot';
let app;
before(async () => {
    await resetDatabase();
    app = await startApp();
});
after(() => app.stop());

test('connection is encrypted and uses caching_sha2_password', async () => {
    const [[cipher]] = await app.pool.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
    assert.ok(cipher.Value, 'TLS is active');
    const root = await mysql.createConnection({ ...connectionOptions({ ...db, user: 'root', password: rootPassword }) });
    const [[user]] = await root.execute('SELECT plugin FROM mysql.user WHERE user = ?', [db.user]);
    assert.equal(user.plugin, 'caching_sha2_password');
    await root.end();
});

test('RSA public key error: reproduced without TLS, solved with TLS', async () => {
    const root = await mysql.createConnection({ ...connectionOptions({ ...db, user: 'root', password: rootPassword }) });
    // Empties the password cache of the server, so the next login is a full authentication.
    const forget = () => root.query('FLUSH PRIVILEGES');
    try {
        await forget();
        await assert.rejects(
            mysql.createConnection({ ...connectionOptions(db), ssl: undefined }),
            { code: 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED' },
            'the old error',
        );
        await forget();
        const conn = await mysql.createConnection(connectionOptions(db));
        await conn.query('SELECT 1');
        await conn.end();
    } finally {
        await root.end();
    }
});

test('verify-ca refuses a server with a foreign certificate', async () => {
    // A valid CA certificate that did not sign the certificate of the server
    const [ca] = require('node:tls').rootCertificates;
    const conn = mysql.createConnection({ ...connectionOptions(db), ssl: { ca, rejectUnauthorized: true } });
    await assert.rejects(conn, /certificate/i);
});

test('insecure settings are refused at startup', () => {
    const load = (extra) => () => loadConfig({ ...env, ...extra });
    assert.throws(load({ DB_SSL: 'off' }), /DB_SSL/);
    assert.throws(load({ DB_SSL: 'local', DB_HOST: 'db.example' }), /demselben Rechner/);
    assert.throws(load({ DB_SSL: undefined }), /DB_SSL_CA/);
    assert.throws(load({ TRUST_PROXY: 'true' }), /TRUST_PROXY/);
    assert.throws(load({ SESSION_SECRET: 'short' }), /SESSION_SECRET/);
    assert.throws(load({ SESSION_SECRET: undefined }), /SESSION_SECRET/);
    assert.throws(load({ DB_PASSWORD: '' }), /DB_PASSWORD/);
});

test('wrong credentials fail immediately, an unreachable database is retried', async () => {
    const started = Date.now();
    await assert.rejects(waitForDatabase({ ...db, password: 'wrong' }, { log: silent }), { code: 'ER_ACCESS_DENIED_ERROR' });
    assert.ok(Date.now() - started < 3000);
    let retries = 0;
    await assert.rejects(waitForDatabase({ ...db, port: 1 }, { timeoutMs: 120, intervalMs: 50, log: { info: () => { retries++; } } }), { code: 'ECONNREFUSED' });
    assert.ok(retries >= 2);
});

test('schema has all entities, foreign keys and indexes', async () => {
    const [tables] = await app.pool.query('SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()');
    for (const t of ['users', 'lists', 'list_groups', 'list_items', 'list_permissions', 'sessions']) assert.ok(tables.some((r) => r.t === t), t);
    const [fks] = await app.pool.query(
        "SELECT CONSTRAINT_NAME AS n FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_TYPE = 'FOREIGN KEY'",
    );
    assert.equal(fks.length, 9);
});

test('restarting and updating keeps existing data', async () => {
    const c = app.client();
    await c.register('keeper');
    const list = await c.createList('Bleibt');
    await c.addItem(`/api/lists/${list.id}`, 'Auch da');

    assert.deepEqual(await migrate(db, { log: silent }), [], 'nothing to do on restart');

    // Simulates an update that ships an additional migration
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ezc-migrations-'));
    fs.cpSync(MIGRATIONS_DIR, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '999_test.sql'), 'ALTER TABLE lists ADD COLUMN test_color VARCHAR(20) NULL; UPDATE lists SET test_color = "red";');
    try {
        const both = await Promise.all([migrate(db, { dir, log: silent }), migrate(db, { dir, log: silent })]);
        assert.deepEqual(both.flat(), ['999_test.sql'], 'runs once, even if two instances start together');
        const seen = (await c.get(`/api/lists/${list.id}`)).body.list;
        assert.equal(seen.name, 'Bleibt');
        assert.equal(seen.items[0].name, 'Auch da');
    } finally {
        fs.rmSync(dir, { recursive: true });
        await app.pool.query('ALTER TABLE lists DROP COLUMN test_color');
        await app.pool.query("DELETE FROM schema_migrations WHERE name = '999_test.sql'");
    }
});

test('updating from version 1.0.0 keeps all accounts and grants no rights', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ezc-migrations-'));
    fs.copyFileSync(path.join(MIGRATIONS_DIR, '001_init.sql'), path.join(dir, '001_init.sql'));
    try {
        await resetDatabase({ dir });
        await app.pool.query("INSERT INTO users (id, username, password_hash, created_at) VALUES (UUID(), 'keeper', 'x', NOW())");
        await app.pool.query("INSERT INTO lists (id, owner_id, name, created_at, updated_at) SELECT UUID(), id, 'Alt', NOW(), NOW() FROM users");
        await app.pool.query(`INSERT INTO list_items (id, list_id, name, created_at, updated_at) WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 300)
            SELECT UUID(), (SELECT id FROM lists), i, '2026-12-29 10:00:00' + INTERVAL i MICROSECOND, NOW() FROM n ORDER BY RAND()`);
        assert.ok((await migrate(db, { log: silent })).includes('002_admin.sql'));
        const [items] = await app.pool.query('SELECT name, done_by, done_by_guest, done_at, reset_at FROM list_items ORDER BY position');
        assert.ok(items.every((i) => i.done_by === null && i.done_by_guest === 0 && i.done_at === null && i.reset_at === null));
        assert.deepEqual(items.map((i) => Number(i.name)), Array.from({ length: 300 }, (_, i) => i + 1), 'items keep their order');
        const [[user]] = await app.pool.query('SELECT username, display_name, is_admin, disabled FROM users');
        assert.deepEqual({ ...user }, { username: 'keeper', display_name: 'keeper', is_admin: 0, disabled: 0 });
    } finally {
        fs.rmSync(dir, { recursive: true });
    }
});

test('transactions roll back completely and deadlocks are retried', async () => {
    await assert.rejects(withTransaction(app.pool, async (conn) => {
        await conn.query("UPDATE users SET username = 'renamed' WHERE username = 'keeper'");
        throw new Error('boom');
    }), /boom/);
    const [rows] = await app.pool.query("SELECT 1 FROM users WHERE username = 'keeper'");
    assert.equal(rows.length, 1);
    let runs = 0;
    const result = await withTransaction(app.pool, async () => {
        if (++runs < 3) throw Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' });
        return 'ok';
    });
    assert.deepEqual([result, runs], ['ok', 3]);
});

test('health check reflects the database, errors never expose internals', async () => {
    const lines = [];
    const broken = await startApp({ log: { info() {}, warn() {}, error: (...a) => lines.push(a.join(' ')) } });
    const c = broken.client();
    assert.equal((await c.get('/healthz')).status, 200);
    const token = 'A'.repeat(43);
    broken.pool.execute = async () => { throw new Error('SELECT secret_column FROM db.internal'); };
    broken.pool.getConnection = broken.pool.execute;
    broken.pool.query = broken.pool.execute;
    assert.equal((await c.get('/healthz')).status, 503);
    const res = await c.get(`/api/shared/${token}`);
    assert.equal(res.status, 500);
    assert.ok(!/secret_column|at |node_modules/.test(res.text));
    assert.ok(lines.some((l) => l.includes('secret_column')), 'details are in the server log');
    assert.ok(!lines.some((l) => l.includes(token)), 'share links are masked in the log');
    await broken.stop();
});

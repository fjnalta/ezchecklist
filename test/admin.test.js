'use strict';

const { test, after, beforeEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');
const { env, resetDatabase, startApp, silent, PASSWORD, randomUUID } = require('./helper');

const cli = (script, ...args) => promisify(execFile)(process.execPath, [path.join(__dirname, '..', 'src', 'cli', script), ...args], { env: { ...process.env, ...env } })
    .then((r) => ({ code: 0, ...r }), (err) => err);

let app;
let admin;
let anna;
let ben;
let ids;
const audit = [];
const login = (username, password = PASSWORD) => app.client().post('/api/auth/login', { username, password });

beforeEach(async () => {
    await app?.stop();
    await resetDatabase();
    audit.length = 0;
    app = await startApp({ log: { ...silent, info: (line) => audit.push(line) } });
    [admin, anna, ben] = [app.client(), app.client(), app.client()];
    ids = {};
    for (const [c, name] of [[admin, 'chef'], [anna, 'anna'], [ben, 'ben']]) ids[name] = (await c.register(name)).body.user.id;
    await app.pool.query("UPDATE users SET is_admin = 1 WHERE username = 'chef'");
});
after(() => app.stop());

describe('administrator rights', () => {
    test('nobody becomes administrator by registering or through the API', async () => {
        assert.equal((await anna.get('/api/session')).body.user.isAdmin, false);
        assert.equal((await admin.get('/api/session')).body.user.isAdmin, true);
        const captcha = (await anna.get('/api/captcha')).body.id;
        assert.equal((await app.client().post('/api/auth/register', { username: 'eve', password: PASSWORD, captchaId: captcha, captchaAnswer: 'ABCDE', isAdmin: true })).status, 400);
    });

    test('all routes are closed to everybody else', async () => {
        const routes = [
            ['GET', '/api/admin/users'], ['GET', '/api/admin/lists'], ['POST', '/api/admin/users', { username: 'x-new' }],
            ['PATCH', `/api/admin/users/${ids.anna}`, { isAdmin: true }], ['POST', `/api/admin/users/${ids.ben}/reset-password`, {}], ['DELETE', `/api/admin/users/${ids.ben}`],
        ];
        for (const [method, url, body] of routes) {
            assert.equal((await anna.request(method, url, body)).status, 403, `${method} ${url}`);
            assert.equal((await app.client().request(method, url, body)).status, 401, `${method} ${url}`);
        }
        assert.equal((await admin.get('/api/admin/users')).body.total, 3);
    });

    test('the command line grants and revokes the right', async () => {
        assert.match((await cli('set-admin.js', 'ANNA')).stdout, /anna ist jetzt Admin/);
        assert.equal((await anna.get('/api/admin/users')).status, 200, 'without signing in again');
        assert.match((await cli('set-admin.js', 'anna', '--revoke')).stdout, /kein Admin mehr/);
        assert.equal((await anna.get('/api/admin/users')).status, 403);
        assert.equal((await cli('set-admin.js', 'nobody')).code, 1);
        assert.equal((await cli('set-admin.js')).code, 1);
    });

    test('administrators cannot lock themselves out', async () => {
        const self = `/api/admin/users/${ids.chef}`;
        for (const res of [await admin.patch(self, { isAdmin: false }), await admin.patch(self, { disabled: true }), await admin.delete(self), await admin.post(`${self}/reset-password`)]) {
            assert.equal(res.body.error.code, 'IS_SELF');
        }
    });

    test('two administrators cannot remove each other at the same time', async () => {
        for (let i = 0; i < 8; i++) {
            await app.pool.query('UPDATE users SET is_admin = 1 WHERE username IN ("chef", "anna")');
            const results = await Promise.all([admin.patch(`/api/admin/users/${ids.anna}`, { isAdmin: false }), anna.patch(`/api/admin/users/${ids.chef}`, { isAdmin: false })]);
            assert.deepEqual(results.map((r) => r.status).sort(), [204, 403]);
            const [[{ n }]] = await app.pool.query('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1');
            assert.equal(n, 1);
        }
    });
});

describe('managing users', () => {
    test('search, paging and no secrets in the answer', async () => {
        const res = await admin.get('/api/admin/users?search=NN');
        assert.deepEqual(res.body.users.map((u) => u.username), ['anna']);
        assert.ok(!/password|argon/.test(res.text));
        assert.equal((await admin.get('/api/admin/users?search=%25')).body.total, 0, 'wildcards are plain text');
        assert.equal((await admin.get('/api/admin/users?search=_')).body.total, 0);
        for (const page of ['0', '-1', 'x', '1;DROP TABLE users', '1.5']) assert.equal((await admin.get(`/api/admin/users?page=${encodeURIComponent(page)}`)).status, 400, page);

        await app.pool.query(`INSERT INTO users (id, username, password_hash, created_at) WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 60)
            SELECT UUID(), CONCAT('user', LPAD(i, 3, '0')), 'x', UTC_TIMESTAMP() FROM n`);
        const [one, two] = [(await admin.get('/api/admin/users')).body, (await admin.get('/api/admin/users?page=2')).body];
        assert.deepEqual([one.total, one.users.length, two.users.length], [63, 50, 13]);
        assert.equal(new Set([...one.users, ...two.users].map((u) => u.id)).size, 63);
    });

    test('users and lists are found by username and display name', async () => {
        await anna.patch('/api/auth/profile', { displayName: 'Frau Müller' });
        await anna.createList('Zettel');
        for (const search of ['anna', 'müller']) {
            const query = `search=${encodeURIComponent(search)}`;
            assert.deepEqual((await admin.get(`/api/admin/users?${query}`)).body.users.map((u) => [u.username, u.displayName]), [['anna', 'Frau Müller']]);
            const { lists } = (await admin.get(`/api/admin/lists?${query}`)).body;
            assert.ok(lists.some((l) => l.name === 'Zettel' && l.owner === 'Frau Müller' && l.ownerUsername === 'anna'));
        }
        await anna.patch('/api/auth/profile', { displayName: 'anna' });
    });

    test('create an account, even if registration is closed', async () => {
        const closed = await startApp({ env: { REGISTRATION_ENABLED: 'false' } });
        const c = closed.client({ jar: admin.jar });
        const { status, body } = await c.post('/api/admin/users', { username: 'clara' });
        assert.equal(status, 201);
        assert.equal((await login('clara', body.password)).status, 200);
        assert.equal((await c.post('/api/admin/users', { username: 'Clara' })).body.error.code, 'USERNAME_TAKEN');
        assert.equal((await c.post('/api/admin/users', { username: '<b>' })).status, 400);
        await closed.stop();
    });

    test('reset a password: old one and all sessions become invalid', async () => {
        const stream = await anna.events();
        const { password } = (await admin.post(`/api/admin/users/${ids.anna}/reset-password`)).body;
        await stream.closed();
        assert.equal((await anna.get('/api/session')).body.user, null);
        assert.equal((await login('anna')).status, 401);
        assert.equal((await login('anna', password)).status, 200);
        assert.ok(!audit.join().includes(password), 'the password is not logged');
    });

    test('lock and unlock: takes effect immediately, lists are kept', async () => {
        const list = await anna.createList('Bleibt');
        const stream = await anna.events();
        assert.equal((await admin.patch(`/api/admin/users/${ids.anna}`, { disabled: true })).status, 204);
        await stream.closed();
        assert.equal((await anna.get('/api/lists')).status, 401);
        assert.equal((await login('anna')).body.error.code, 'ACCOUNT_DISABLED');
        assert.equal((await login('anna', 'wrong wrong')).body.error.code, 'INVALID_CREDENTIALS', 'not revealed without the password');
        await admin.patch(`/api/admin/users/${ids.anna}`, { disabled: false });
        const again = app.client();
        assert.equal((await again.post('/api/auth/login', { username: 'anna', password: PASSWORD })).status, 200);
        assert.equal((await again.get(`/api/lists/${list.id}`)).status, 200);
    });

    test('delete an account with its lists, members are informed', async () => {
        const list = await anna.createList('Gemeinsam');
        await anna.post(`/api/lists/${list.id}/members`, { username: 'ben', role: 'write' });
        const own = await ben.createList('Bens Liste');
        await ben.post(`/api/lists/${own.id}/members`, { username: 'anna', role: 'read' });
        const stream = await ben.events();
        assert.equal((await admin.delete(`/api/admin/users/${ids.anna}`)).status, 204);
        assert.equal((await stream.list(list.id)).data.version, null);
        assert.equal((await ben.get(`/api/lists/${list.id}`)).status, 404);
        assert.equal((await ben.get(`/api/lists/${own.id}`)).status, 200, 'lists of others stay');
        assert.equal((await login('anna')).status, 401);
        assert.equal((await admin.delete(`/api/admin/users/${ids.anna}`)).status, 404);
        stream.close();
    });

    test('every change is logged', async () => {
        await admin.patch(`/api/admin/users/${ids.anna}`, { isAdmin: true });
        await admin.delete(`/api/admin/users/${ids.ben}`);
        assert.deepEqual(audit.filter((l) => l.startsWith('[Verwaltung]')), ['[Verwaltung] chef: Admin-Rechte von "anna" vergeben', '[Verwaltung] chef: Konto "ben" mit 0 Liste(n) gelöscht']);
    });
});

describe('managing lists', () => {
    test('administrators find, open, change and delete every list', async () => {
        const list = await anna.createList('Annas Geheimnis');
        const url = `/api/lists/${list.id}`;
        await anna.addItem(url, 'x');
        for (const search of ['geheim', 'ANNA']) {
            const { lists } = (await admin.get(`/api/admin/lists?search=${search}`)).body;
            assert.deepEqual(lists.map((l) => [l.name, l.owner, l.visibility, l.total, l.done, l.members]), [['Annas Geheimnis', 'anna', 'private', 1, 0, 0]]);
        }
        assert.equal((await admin.get('/api/lists')).body.lists.length, 0, 'not mixed into the own overview');
        assert.equal((await admin.get(url)).body.list.role, 'admin');

        const annaStream = await anna.events();
        await admin.addItem(url, 'vom Admin');
        await annaStream.list(list.id);
        assert.equal((await admin.patch(url, { name: 'Umbenannt' })).status, 200);
        assert.equal((await admin.post(`${url}/members`, { username: 'anna', role: 'read' })).body.error.code, 'IS_OWNER');
        const [member] = (await admin.post(`${url}/members`, { username: 'ben', role: 'read' })).body.members;
        assert.equal((await admin.delete(`${url}/members/${member.id}`)).status, 204);
        assert.ok((await admin.patch(url, { visibility: 'public' })).body.list.shareToken);

        const seen = annaStream.events.length;
        assert.equal((await admin.delete(url)).status, 204);
        assert.equal((await annaStream.list(list.id, seen)).data.version, null, 'the owner is informed');
        annaStream.close();
    });

    test('administrators get live updates for foreign lists, but only as long as they are administrator', async () => {
        const list = await anna.createList('Fremd');
        const stream = await admin.events();
        await anna.addItem(`/api/lists/${list.id}`, 'Inhalt');
        for (let i = 0; i < 40 && !stream.events.some((e) => e.event === 'foreign-list'); i++) await new Promise((r) => { setTimeout(r, 25); });
        const event = stream.events.find((e) => e.event === 'foreign-list');
        assert.equal(event.data.id, list.id);
        assert.ok(!JSON.stringify(stream.events).includes('Inhalt'));

        await app.pool.query('UPDATE users SET is_admin = 1 WHERE username = "ben"');
        await ben.patch(`/api/admin/users/${ids.chef}`, { isAdmin: false });
        await stream.closed();
        assert.equal((await admin.get(`/api/lists/${list.id}`)).status, 404);
        assert.equal((await admin.post(`/api/lists/${list.id}/items`, { id: randomUUID(), name: 'x' })).status, 404);
    });
});

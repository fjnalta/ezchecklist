'use strict';

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { resetDatabase, startApp, CAPTCHA, PASSWORD, randomUUID } = require('./helper');

let app;
before(async () => {
    await resetDatabase();
    app = await startApp({ env: { TRUST_PROXY: '1' } });
});
after(() => app.stop());

describe('registration', () => {
    test('creates the account, signs in and stores an Argon2id hash', async () => {
        const c = app.client();
        const res = await c.register('anna');
        assert.equal(res.status, 201);
        assert.equal(res.body.user.username, 'anna');
        assert.equal((await c.get('/api/session')).body.user.username, 'anna');
        const [[row]] = await app.pool.query("SELECT password_hash FROM users WHERE username = 'anna'");
        assert.match(row.password_hash, /^\$argon2id\$/);
        assert.ok(!res.text.includes('argon2'));
    });

    test('user names are unique, regardless of case', async () => {
        const res = await app.client().register('ANNA');
        assert.equal(res.status, 409);
        assert.equal(res.body.error.code, 'USERNAME_TAKEN');
    });

    test('invalid input is rejected with a helpful message and a field name', async () => {
        const c = app.client();
        for (const [username, password, field] of [
            ['ab', PASSWORD, 'username'], ['a b c', PASSWORD, 'username'], ['<script>', PASSWORD, 'username'],
            ['x'.repeat(33), PASSWORD, 'username'], [{ $ne: 1 }, PASSWORD, 'username'], [undefined, PASSWORD, 'username'],
            ['valid', 'short', 'password'], ['valid', 'aaaaaaaaaaaa', 'password'], ['valid', 'x1y2'.repeat(40), 'password'],
            ['longusername', 'longusername', 'password'],
        ]) {
            const res = await c.register(username, password);
            assert.equal(res.status, 400, `${username}/${password}`);
            assert.equal(res.body.error.field, field);
        }
    });

    test('simultaneous registrations with one name create one account', async () => {
        const results = await Promise.all([1, 2, 3, 4].map(() => app.client().register('racer')));
        assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409, 409]);
    });

    test('can be disabled by configuration', async () => {
        const closed = await startApp({ env: { REGISTRATION_ENABLED: 'false' } });
        const res = await closed.client().register('nobody');
        assert.equal(res.status, 403);
        assert.equal((await closed.client().get('/api/session')).body.registrationEnabled, false);
        await closed.stop();
    });
});

describe('CAPTCHA', () => {
    const submit = (c, username, captchaId, captchaAnswer) => c.post('/api/auth/register', { username, password: PASSWORD, captchaId, captchaAnswer });

    test('delivers an image, never the solution', async () => {
        const res = await app.client().get('/api/captcha');
        assert.match(res.body.svg, /^<svg/);
        assert.ok(!res.text.includes(CAPTCHA));
        assert.equal(res.headers['cache-control'], 'no-store');
    });

    test('wrong answer is rejected, the correct answer still works afterwards', async () => {
        const c = app.client();
        const { body } = await c.get('/api/captcha');
        const wrong = await submit(c, 'captcha1', body.id, 'WRONG');
        assert.equal(wrong.body.error.code, 'CAPTCHA_WRONG');
        assert.equal((await submit(c, 'captcha1', body.id, ' abcde ')).status, 201, 'case and blanks do not matter');
    });

    test('a taken user name does not use up the solved CAPTCHA', async () => {
        const c = app.client();
        const { body } = await c.get('/api/captcha');
        assert.equal((await submit(c, 'captcha1', body.id, CAPTCHA)).status, 409);
        assert.equal((await submit(c, 'captcha2', body.id, CAPTCHA)).status, 201);
    });

    test('works only once, even for simultaneous requests', async () => {
        const { body } = await app.client().get('/api/captcha');
        const results = await Promise.all(['once1', 'once2', 'once3'].map((n) => submit(app.client(), n, body.id, CAPTCHA)));
        assert.equal(results.filter((r) => r.status === 201).length, 1);
        assert.equal((await submit(app.client(), 'once4', body.id, CAPTCHA)).body.error.code, 'CAPTCHA_EXPIRED');
    });

    test('is locked after five wrong answers', async () => {
        const c = app.client();
        const { body } = await c.get('/api/captcha');
        for (let i = 0; i < 5; i++) assert.equal((await submit(c, 'guesser', body.id, 'XXXXX')).body.error.code, 'CAPTCHA_WRONG');
        assert.equal((await submit(c, 'guesser', body.id, CAPTCHA)).body.error.code, 'CAPTCHA_EXPIRED');
    });

    test('expires', async () => {
        const short = await startApp({ captchaTtlMs: 50 });
        const c = short.client();
        const { body } = await c.get('/api/captcha');
        await new Promise((r) => { setTimeout(r, 80); });
        assert.equal((await submit(c, 'late', body.id, CAPTCHA)).body.error.code, 'CAPTCHA_EXPIRED');
        await short.cleanup();
        const [[{ n }]] = await short.pool.execute('SELECT COUNT(*) AS n FROM captchas WHERE id = ?', [body.id]);
        assert.equal(n, 0, 'cleanup removes expired challenges');
        await short.stop();
    });

    test('missing or malformed ids are rejected', async () => {
        for (const id of [undefined, null, 'x', {}, randomUUID()]) {
            assert.equal((await submit(app.client(), 'malformed', id, CAPTCHA)).body.error.code, 'CAPTCHA_EXPIRED');
        }
    });
});

describe('login and logout', () => {
    test('correct credentials sign in, wrong ones do not reveal which part was wrong', async () => {
        const c = app.client();
        const wrongPassword = await c.post('/api/auth/login', { username: 'anna', password: 'wrong password' });
        const unknownUser = await c.post('/api/auth/login', { username: 'nobody', password: 'wrong password' });
        assert.equal(wrongPassword.status, 401);
        assert.equal(wrongPassword.text, unknownUser.text);
        assert.equal((await c.post('/api/auth/login', { username: 'Anna', password: PASSWORD })).status, 200);
        assert.equal((await c.get('/api/session')).body.user.username, 'anna');
    });

    test('non-string credentials are rejected', async () => {
        for (const body of [{}, { username: { a: 1 }, password: [] }, { username: 'anna', password: 1 }]) {
            assert.equal((await app.client().post('/api/auth/login', body)).status, 401);
        }
        assert.equal((await app.client().post('/api/auth/login', '[]')).status, 400);
        assert.equal((await app.client().post('/api/auth/login', '{broken')).status, 400);
    });

    test('logout invalidates the session on the server', async () => {
        const c = app.client();
        await c.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        const stolen = app.client({ jar: new Map(c.jar) });
        assert.ok((await stolen.get('/api/session')).body.user);
        assert.equal((await c.post('/api/auth/logout')).status, 204);
        assert.equal(c.jar.size, 0, 'cookie is cleared');
        assert.equal((await stolen.get('/api/session')).body.user, null);
        assert.equal((await stolen.get('/api/lists')).status, 401);
    });

    test('changing the password signs out other devices', async () => {
        const a = app.client();
        await a.register('changer');
        const b = app.client();
        await b.post('/api/auth/login', { username: 'changer', password: PASSWORD });
        assert.equal((await a.post('/api/auth/password', { currentPassword: 'nope nope nope', newPassword: 'brand new pass' })).body.error.field, 'currentPassword');
        assert.equal((await a.post('/api/auth/password', { currentPassword: PASSWORD, newPassword: 'brand new pass' })).status, 204);
        assert.ok((await a.get('/api/session')).body.user);
        assert.equal((await b.get('/api/session')).body.user, null);
        assert.equal((await b.post('/api/auth/login', { username: 'changer', password: PASSWORD })).status, 401);
        assert.equal((await b.post('/api/auth/login', { username: 'changer', password: 'brand new pass' })).status, 200);
    });
});

describe('sessions', () => {
    test('cookie is persistent, HttpOnly and SameSite', async () => {
        const c = app.client();
        await c.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        const [cookie] = c.lastSetCookie;
        assert.match(cookie, /^ezchecklist=/);
        assert.match(cookie, /HttpOnly/);
        assert.match(cookie, /SameSite=Lax/);
        const days = (new Date(/Expires=([^;]+)/.exec(cookie)[1]) - Date.now()) / 86400000;
        assert.ok(days > 179 && days < 181, 'survives closing the browser');
    });

    test('over HTTPS a separate __Host- cookie with Secure is used', async () => {
        const jar = new Map();
        const https = app.client({ https: true, jar });
        await https.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        assert.match(https.lastSetCookie[0], /^__Host-ezchecklist=.*Secure/);
        // The same browser over plain HTTP: no interference in either direction
        const http = app.client({ jar });
        assert.equal((await http.get('/api/session')).body.user, null);
        assert.equal((await http.post('/api/auth/login', { username: 'anna', password: PASSWORD })).status, 200);
        assert.ok((await http.get('/api/session')).body.user);
        assert.ok((await https.get('/api/session')).body.user);
    });

    test('survives a restart of the application', async () => {
        const first = await startApp();
        const c = first.client();
        await c.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        await first.stop();
        const second = await startApp();
        assert.equal((await second.client({ jar: c.jar }).get('/api/session')).body.user.username, 'anna');
        await second.stop();
    });

    test('a planted session id is replaced on login (fixation)', async () => {
        const c = app.client();
        c.jar.set('ezchecklist', { value: 's%3Aplanted.signature' });
        await c.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        const first = c.jar.get('ezchecklist').value;
        assert.ok(!first.includes('planted'));
        await c.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        assert.notEqual(c.jar.get('ezchecklist').value, first);
        const old = app.client({ jar: new Map([['ezchecklist', { value: first }]]) });
        assert.equal((await old.get('/api/session')).body.user, null, 'previous id is dead');
    });

    test('the raw session id is not stored in the database', async () => {
        const c = app.client();
        await c.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        const sid = decodeURIComponent(c.jar.get('ezchecklist').value).slice(2).split('.')[0];
        const [rows] = await app.pool.query('SELECT * FROM sessions');
        assert.ok(rows.length && !JSON.stringify(rows).includes(sid));
    });

    test('anonymous visitors do not create sessions', async () => {
        const [[before]] = await app.pool.query('SELECT COUNT(*) AS n FROM sessions');
        const c = app.client();
        await c.get('/api/session');
        await c.get('/api/captcha');
        assert.equal(c.jar.size, 0);
        const [[now]] = await app.pool.query('SELECT COUNT(*) AS n FROM sessions');
        assert.equal(now.n, before.n);
    });

    test('active sessions are extended, but a logged-out session never comes back', async () => {
        const c = app.client();
        await c.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        const [[{ id }]] = await app.pool.query('SELECT id_hash AS id FROM sessions ORDER BY created_at DESC LIMIT 1');
        const age = () => app.pool.execute(
            `UPDATE sessions SET data = JSON_SET(data, '$.loginAt', ?), expires_at = UTC_TIMESTAMP(3) + INTERVAL 5 DAY WHERE id_hash = ?`,
            [Date.now() - 2 * 86400000, id],
        );
        await age();
        await c.get('/api/session');
        assert.equal(c.lastSetCookie.length, 1, 'cookie is renewed');
        const [[row]] = await app.pool.execute('SELECT DATEDIFF(expires_at, UTC_TIMESTAMP()) AS days FROM sessions WHERE id_hash = ?', [id]);
        assert.ok(row.days > 170);
        await c.get('/api/session');
        assert.equal(c.lastSetCookie.length, 0, 'at most once a day');

        for (let i = 0; i < 10; i++) {
            const r = app.client();
            await r.post('/api/auth/login', { username: 'anna', password: PASSWORD });
            await app.pool.query("UPDATE sessions SET data = JSON_SET(data, '$.loginAt', 1)");
            const stale = app.client({ jar: new Map(r.jar) });
            await Promise.all([stale.get('/api/session'), r.post('/api/auth/logout'), stale.get('/api/session')]);
            assert.equal((await stale.get('/api/session')).body.user, null);
        }
    });

    test('expired sessions are ignored and cleaned up', async () => {
        const c = app.client();
        await c.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        await app.pool.query('UPDATE sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND');
        assert.equal((await c.get('/api/session')).body.user, null);
        await app.cleanup();
        const [[{ n }]] = await app.pool.query('SELECT COUNT(*) AS n FROM sessions');
        assert.equal(n, 0);
    });
});

describe('abuse protection', () => {
    test('brute force: login is blocked after repeated failures, also for the right password', async () => {
        const limited = await startApp({ limits: { loginPerIpAndUser: 3 } });
        const c = limited.client();
        for (let i = 0; i < 3; i++) assert.equal((await c.post('/api/auth/login', { username: 'anna', password: 'wrong wrong' })).status, 401);
        const blocked = await c.post('/api/auth/login', { username: 'ANNA ', password: PASSWORD });
        assert.equal(blocked.status, 429);
        assert.equal(blocked.body.error.code, 'RATE_LIMITED');
        assert.equal((await c.post('/api/auth/login', { username: 'racer', password: PASSWORD })).status, 200, 'other users are unaffected');
        await limited.stop();
    });

    test('successful logins do not count towards the limit', async () => {
        const limited = await startApp({ limits: { loginPerIp: 2, loginPerIpAndUser: 2, loginPerUser: 2 } });
        for (let i = 0; i < 5; i++) assert.equal((await limited.client().post('/api/auth/login', { username: 'anna', password: PASSWORD })).status, 200);
        await limited.stop();
    });

    test('guessing the current password in the settings is limited too', async () => {
        const limited = await startApp({ limits: { loginPerIpAndUser: 2 } });
        const c = limited.client();
        await c.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        const attempt = () => c.post('/api/auth/password', { currentPassword: 'wrong wrong', newPassword: 'whatever 123' });
        assert.deepEqual([(await attempt()).status, (await attempt()).status, (await attempt()).status], [400, 400, 429]);
        await limited.stop();
    });

    test('registrations, CAPTCHAs and general requests are limited', async () => {
        const limited = await startApp({ limits: { register: 1, captcha: 2, api: 6 } });
        const c = limited.client();
        assert.equal((await c.register('limited1')).status, 201);
        assert.equal((await c.register('limited2')).status, 429);
        assert.equal((await c.get('/api/captcha')).status, 429);
        await c.get('/api/session');
        assert.equal((await c.get('/api/session')).status, 429);
        await limited.stop();
    });

    test('spoofed X-Forwarded-For is ignored without TRUST_PROXY', async () => {
        const limited = await startApp({ limits: { captcha: 1 } });
        const c = limited.client();
        assert.equal((await c.get('/api/captcha', { 'X-Forwarded-For': '1.1.1.1' })).status, 200);
        assert.equal((await c.get('/api/captcha', { 'X-Forwarded-For': '2.2.2.2' })).status, 429);
        await limited.stop();
    });

    test('CSRF: writes from foreign origins are rejected', async () => {
        const c = app.client();
        await c.post('/api/auth/login', { username: 'anna', password: PASSWORD });
        const create = (headers) => c.post('/api/lists', { name: 'csrf' }, headers);
        const own = `http://127.0.0.1:${app.port}`;
        const hostHeader = { Host: `127.0.0.1:${app.port}` };
        assert.equal((await create({ 'X-Requested-With': '' })).status, 403, 'custom header missing');
        assert.equal((await create({ 'Sec-Fetch-Site': 'cross-site' })).status, 403);
        assert.equal((await create({ 'Sec-Fetch-Site': 'same-site' })).status, 403);
        assert.equal((await create({ Origin: 'https://evil.example', ...hostHeader })).status, 403);
        assert.equal((await create({ Origin: 'null', ...hostHeader })).status, 403);
        assert.equal((await create({ Origin: own, ...hostHeader })).status, 201);
        assert.equal((await create({ 'Sec-Fetch-Site': 'same-origin', Origin: 'https://proxy.example', ...hostHeader })).status, 201);
        assert.equal((await c.get('/api/session')).headers['access-control-allow-origin'], undefined);
    });

    test('APP_URL is accepted as origin when the proxy rewrites the Host header', async () => {
        const proxied = await startApp({ env: { APP_URL: 'https://checklist.example/' } });
        const c = proxied.client();
        const login = (Origin) => c.post('/api/auth/login', { username: 'anna', password: PASSWORD }, { Origin });
        assert.equal((await login('https://checklist.example')).status, 200);
        assert.equal((await login('https://other.example')).status, 403);
        await proxied.stop();
    });
});

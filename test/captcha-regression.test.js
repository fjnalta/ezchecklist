'use strict';

/**
 * Reproduces "CAPTCHA ist falsch oder abgelaufen".
 *
 * The source code of the previous version was not available, so the usual
 * implementation (solution stored in the express session) is rebuilt here. For
 * each likely cause the first half of a test proves that the old pattern fails
 * although the user typed the right answer, the second half proves that
 * ezChecklist works under exactly the same conditions.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const session = require('express-session');
const { resetDatabase, startApp, CAPTCHA, PASSWORD } = require('./helper');

const delay = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function startNaive({ secure = false } = {}) {
    const app = express();
    app.use(express.json());
    app.use(session({ secret: 'x', resave: false, saveUninitialized: true, cookie: { secure } }));
    let n = 0;
    app.get('/api/captcha', (req, res) => {
        const answer = `ANSWER${++n}`;
        req.session.captcha = answer;
        res.json({ answer });
    });
    app.get('/api/other', async (req, res) => {
        await delay(40); // loaded the session before the captcha was stored
        req.session.lastSeen = Date.now();
        res.json({});
    });
    app.post('/api/auth/register', (req, res) => {
        const ok = Boolean(req.session.captcha) && req.session.captcha === req.body.captchaAnswer;
        res.status(ok ? 201 : 400).json(ok ? {} : { error: 'CAPTCHA ist falsch oder abgelaufen.' });
    });
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    return { port: server.address().port, stop: () => { server.closeAllConnections(); return new Promise((r) => { server.close(r); }); } };
}

let app;
let Client;
before(async () => {
    await resetDatabase();
    app = await startApp();
    Client = app.client().constructor;
});
after(() => app.stop());

const oldRegister = (c, captchaAnswer) => c.post('/api/auth/register', { captchaAnswer });
const newRegister = (c, username, captchaId) => c.post('/api/auth/register', { username, password: PASSWORD, captchaId, captchaAnswer: CAPTCHA });

test('cause 1: Secure cookie while the page is opened via http://', async () => {
    const old = await startNaive({ secure: true });
    const c = new Client(old.port);
    const { body } = await c.get('/api/captcha');
    assert.equal(c.jar.size, 0, 'the browser never gets a session cookie');
    assert.equal((await oldRegister(c, body.answer)).status, 400, 'bug reproduced');
    await old.stop();

    const n = app.client();
    const captcha = await n.get('/api/captcha');
    assert.equal((await newRegister(n, 'cause1', captcha.body.id)).status, 201);
    assert.ok((await n.get('/api/session')).body.user, 'and the session works over HTTP');
});

test('cause 2: a parallel request overwrites the session', async () => {
    const old = await startNaive();
    const c = new Client(old.port);
    await c.get('/api/captcha');
    const slow = c.get('/api/other');
    await delay(10);
    const { body } = await c.get('/api/captcha');
    await slow;
    assert.equal((await oldRegister(c, body.answer)).status, 400, 'bug reproduced');
    await old.stop();

    const n = app.client();
    const [captcha] = await Promise.all([n.get('/api/captcha'), n.get('/api/session'), n.get('/api/session'), n.get('/api/captcha')]);
    assert.equal((await newRegister(n, 'cause2', captcha.body.id)).status, 201);
});

test('cause 3: two first requests get two different sessions, only one cookie survives', async () => {
    const old = await startNaive();
    const c = new Client(old.port);
    const first = c.get('/api/captcha');
    const second = c.get('/api/other'); // answers later and replaces the cookie
    const { body } = await first;
    await second;
    assert.equal((await oldRegister(c, body.answer)).status, 400, 'bug reproduced');
    await old.stop();

    const n = app.client();
    const [a, b] = await Promise.all([n.get('/api/captcha'), n.get('/api/captcha')]);
    assert.equal((await newRegister(n, 'cause3a', a.body.id)).status, 201);
    assert.equal((await newRegister(app.client(), 'cause3b', b.body.id)).status, 201);
});

test('the challenge is stored before the browser gets the response', async () => {
    const n = app.client();
    for (let i = 0; i < 20; i++) {
        const { body } = await n.get('/api/captcha');
        const [rows] = await app.pool.execute('SELECT 1 FROM captchas WHERE id = ?', [body.id]);
        assert.equal(rows.length, 1);
    }
});

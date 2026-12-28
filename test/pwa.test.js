'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resetDatabase, startApp } = require('./helper');
const { collectAssets } = require('../src/app');

const PUBLIC = path.join(__dirname, '..', 'public');
let app;
let c;
before(async () => {
    await resetDatabase();
    app = await startApp({ env: { TRUST_PROXY: '1' } });
    c = app.client();
});
after(() => app.stop());

/** Width and height from the header of a PNG file */
const pngSize = (file) => { const b = fs.readFileSync(file); return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`; };

test('manifest is valid and all icons exist in the declared size', async () => {
    const res = await c.get('/manifest.webmanifest');
    assert.match(res.headers['content-type'], /application\/manifest\+json/);
    const m = JSON.parse(res.text);
    assert.equal(m.display, 'standalone');
    assert.equal(m.start_url, '/');
    for (const size of ['192x192', '512x512']) for (const purpose of ['any', 'maskable']) {
        const icon = m.icons.find((i) => i.sizes === size && i.purpose === purpose);
        assert.equal(pngSize(path.join(PUBLIC, icon.src)), size);
    }
});

test('iOS metadata is complete', async () => {
    const { text } = await c.get('/');
    for (const part of ['rel="manifest"', 'apple-mobile-web-app-capable" content="yes"', 'apple-mobile-web-app-title', 'apple-mobile-web-app-status-bar-style',
        'viewport-fit=cover', 'rel="apple-touch-icon"']) assert.ok(text.includes(part), part);
    assert.equal(pngSize(path.join(PUBLIC, 'icons/apple-touch-icon.png')), '180x180');
});

test('service worker lists every file and gets a new version with every change', async () => {
    const res = await c.get('/sw.js');
    assert.match(res.headers['content-type'], /javascript/);
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.ok(!res.text.includes('__VERSION__') && !res.text.includes('__ASSETS__'));
    const assets = JSON.parse(/ASSETS = (\[.*?\]);/s.exec(res.text)[1]);
    for (const url of assets) assert.equal((await c.get(url)).status, 200, url);
    for (const url of ['/', '/js/app.js', '/js/views/list.js', '/css/style.css', '/fonts/nunito-latin-wght-normal.woff2']) assert.ok(assets.includes(url), url);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ezc-public-'));
    fs.cpSync(PUBLIC, dir, { recursive: true });
    assert.equal(collectAssets(dir).version, collectAssets().version);
    fs.appendFileSync(path.join(dir, 'js/app.js'), '\n');
    assert.notEqual(collectAssets(dir).version, collectAssets().version);
    fs.rmSync(dir, { recursive: true });
});

test('app addresses deliver the user interface, unknown ones a 404', async () => {
    for (const url of ['/', '/login', '/register', '/settings', '/lists/x', '/s/x']) {
        const res = await c.get(url);
        assert.equal(res.status, 200, url);
        assert.match(res.text, /<!doctype html>/);
    }
    for (const url of ['/nope', '/.env', '/package.json', '/src/app.js', '/..%2fpackage.json']) assert.equal((await c.get(url)).status, 404, url);
    assert.equal((await c.get('/api/nope')).body.error.code, 'NOT_FOUND');
});

test('security headers', async () => {
    const plain = (await c.get('/')).headers;
    assert.match(plain['content-security-policy'], /default-src 'self'/);
    assert.ok(!/unsafe|upgrade-insecure/.test(plain['content-security-policy']));
    assert.equal(plain['x-content-type-options'], 'nosniff');
    assert.equal(plain['x-frame-options'], 'DENY');
    assert.equal(plain['referrer-policy'], 'no-referrer');
    assert.equal(plain['x-powered-by'], undefined);
    assert.equal(plain['strict-transport-security'], undefined, 'no HSTS over plain HTTP');
    assert.match((await app.client({ https: true }).get('/')).headers['strict-transport-security'], /max-age=31536000/);
});

'use strict';

/** Tests in a real browser. CHROMIUM_PATH selects the browser (default: /usr/bin/chromium). */
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { resetDatabase, startApp, CAPTCHA, PASSWORD } = require('../helper');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ezc-chromium-'));
const launch = (options = {}) => puppeteer.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
    ...options,
});

let app;
let base;
let browser;
let problems = [];
before(async () => {
    await resetDatabase();
    app = await startApp();
    base = `http://localhost:${app.port}`;
    browser = await launch();
});
after(async () => {
    await browser.close();
    await app.stop();
    fs.rmSync(profile, { recursive: true, force: true });
});
afterEach(() => {
    const seen = problems;
    problems = [];
    assert.deepEqual(seen, [], 'no script errors or CSP violations');
});

async function restartServer() {
    app = await startApp({ port: app.port });
}

function watch(page) {
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => { if (/Content Security Policy|Uncaught/.test(m.text())) problems.push(m.text()); });
    return page;
}

/** New, isolated browser window. With a user name it is signed in already. */
async function open(url = '/', { user, phone = false } = {}) {
    const context = await browser.createBrowserContext();
    const page = watch(await context.newPage());
    if (phone) await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    if (user) {
        const client = app.client();
        const login = await client.post('/api/auth/login', { username: user, password: PASSWORD });
        if (login.status === 401) await client.register(user);
        const [[name, { value }]] = client.jar;
        await context.setCookie({ name, value, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax', expires: Date.now() / 1000 + 86400 });
        page.api = client;
    }
    await page.goto(base + url);
    return page;
}

const names = (page, state = 'Offene') => page.$$eval(`ul[aria-label="${state} Einträge"] .name`, (els) => els.map((e) => e.textContent));
const waitForItem = (page, name, state = 'Offene') => page.waitForFunction(
    (n, s) => [...document.querySelectorAll(`ul[aria-label="${s} Einträge"] .name`)].some((e) => e.textContent === n), {}, name, state,
);
const waitForText = (page, text) => page.waitForFunction((t) => document.body.innerText.includes(t), {}, text);
const button = (page, text, scope = '') => page.waitForSelector(`${scope} ::-p-xpath(.//button[normalize-space(.)="${text}"])`);
const clickButton = async (page, text) => (await button(page, text)).evaluate((b) => b.click());
const settled = (page) => page.waitForFunction(() => !document.querySelector('.item.pending'));

async function add(page, name, quantity = '') {
    await page.type('.add-form input:nth-of-type(1)', name);
    if (quantity) await page.type('.add-form input:nth-of-type(2)', quantity);
    await page.keyboard.press('Enter');
    await waitForItem(page, name);
}
const toggle = (page, name) => page.evaluate((n) => [...document.querySelectorAll('.item')].find((i) => i.querySelector('.name').textContent === n).querySelector('input').click(), name);
async function reset(page, name) {
    await toggle(page, name);
    await clickButton(page, 'Zurücksetzen');
}
async function edit(page, name, field, value) {
    await page.click(`button[aria-label="${name} bearbeiten"]`);
    await page.$eval(`dialog input[name=${field}]`, (el, v) => { el.value = v; }, value);
    await clickButton(page, 'Speichern');
    await page.waitForFunction(() => !document.querySelector('dialog'));
}

test('register, create a list, restart the browser: still signed in', async () => {
    let own = await launch({ userDataDir: profile });
    let page = watch(await own.newPage());
    await page.goto(`${base}/register`);
    await page.waitForSelector('.captcha img');
    await page.type('input[name=username]', 'anna');
    await page.type('input[name=password]', PASSWORD);
    await page.type('input[name=captchaAnswer]', 'XXXXX');
    await clickButton(page, 'Konto anlegen');
    await waitForText(page, 'Die Zeichen stimmen nicht mit dem Bild überein.');
    await page.$eval('input[name=captchaAnswer]', (el) => { el.value = ''; });
    await page.type('input[name=captchaAnswer]', CAPTCHA.toLowerCase());
    await clickButton(page, 'Konto anlegen');
    await waitForText(page, 'Noch keine eigene Liste');

    await clickButton(page, 'Neue Liste');
    await page.type('dialog input[name=name]', 'Wocheneinkauf');
    await clickButton(page, 'Liste anlegen');
    await page.waitForSelector('.add-form');
    await add(page, 'Milch', '2 l');
    await settled(page);
    await own.close();

    own = await launch({ userDataDir: profile });
    page = watch(await own.newPage());
    await page.goto(base);
    await waitForText(page, 'Wocheneinkauf');
    await waitForText(page, '1 von 1 offen');

    await page.goto(`${base}/settings`);
    await clickButton(page, 'Abmelden');
    await waitForText(page, 'Einkaufen und abhaken');
    await page.goto(`${base}/settings`);
    await page.waitForFunction(() => location.pathname === '/login');
    assert.equal(await page.evaluate(() => new Promise((resolve) => {
        const req = indexedDB.open('ezchecklist');
        req.onsuccess = () => { const all = req.result.transaction('cache').objectStore('cache').getAllKeys(); all.onsuccess = () => resolve(all.result.filter((k) => k.startsWith('list')).length); };
    })), 0, 'no list data is left on the device after signing out');
    await own.close();
});

test('two people see each other\'s changes without reloading', async () => {
    const anna = await open('/', { user: 'anna' });
    await app.client().register('ben');
    const list = await anna.api.createList('Gemeinsam');
    const ben = await open('/', { user: 'ben' });
    await waitForText(ben, 'Noch keine eigene Liste');

    await anna.goto(`${base}/lists/${list.id}`);
    await (await anna.waitForSelector('button[aria-label="Liste teilen"]')).click();
    await anna.type('dialog input[name=username]', 'ben');
    await clickButton(anna, 'Einladen');
    await waitForText(ben, 'Gemeinsam');
    await clickButton(ben, 'Neue Liste');
    await ben.keyboard.press('Escape');
    await ben.click('.list-card');
    await ben.waitForSelector('.add-form');
    await anna.keyboard.press('Escape');

    await add(anna, 'Brot');
    await waitForItem(ben, 'Brot');
    await toggle(ben, 'Brot');
    await waitForItem(anna, 'Brot', 'Erledigte');
    for (const page of [anna, ben]) await waitForText(page, 'Abgehakt von ben');
    await edit(ben, 'Brot', 'quantity', '2');
    await waitForText(anna, '2');

    // Typing must not be interrupted by updates of others.
    await anna.focus('.add-form input');
    await anna.keyboard.type('Kä');
    await add(ben, 'Butter');
    await waitForItem(anna, 'Butter');
    await anna.keyboard.type('se');
    await anna.keyboard.press('Enter');
    await waitForItem(ben, 'Käse');

    // Read-only, then removed
    const [member] = (await anna.api.get(`/api/lists/${list.id}/members`)).body.members;
    await anna.api.patch(`/api/lists/${list.id}/members/${member.id}`, { role: 'read' });
    await ben.waitForFunction(() => !document.querySelector('.add-form') && document.querySelector('.item input').disabled);
    await anna.api.delete(`/api/lists/${list.id}/members/${member.id}`);
    await waitForText(ben, 'Liste nicht verfügbar');
});

test('changing the display name updates all open pages, the username stays the login', async () => {
    const anna = await open('/', { user: 'anna' });
    await app.client().register('ben');
    const list = await anna.api.createList('Namensliste');
    await anna.api.post(`/api/lists/${list.id}/members`, { username: 'ben', role: 'write' });
    const ben = await open('/', { user: 'ben' });
    await waitForText(ben, 'von anna');

    const rename = async (value) => {
        await anna.$eval('input[name=displayName]', (el, v) => { el.value = v; }, value);
        await clickButton(anna, 'Speichern');
    };
    await anna.goto(`${base}/settings`);
    await rename(' ');
    await waitForText(anna, 'Der Anzeigename darf nicht leer sein.');
    await rename('Anna <b>Müller</b>');
    await waitForText(anna, 'Anzeigename geändert');
    await anna.waitForFunction(() => document.querySelector('#nav').innerText.includes('Anna <b>Müller</b>'));
    await waitForText(anna, 'Angemeldet als anna');
    await waitForText(ben, 'von Anna <b>Müller</b>');

    const item = await anna.api.addItem(`/api/lists/${list.id}`, 'Tee');
    await anna.api.patch(`/api/lists/${list.id}/items/${item.id}`, { done: true });
    await ben.goto(`${base}/lists/${list.id}`);
    await waitForText(ben, 'Abgehakt von Anna <b>Müller</b>');

    await ben.api.patch('/api/auth/profile', { displayName: 'Benni' });
    await anna.goto(`${base}/lists/${list.id}?share`);
    await anna.waitForSelector('select[aria-label="Berechtigung von Benni (ben)"]');
    await anna.api.patch('/api/auth/profile', { displayName: 'anna' });
    await ben.api.patch('/api/auth/profile', { displayName: 'ben' });
});

/** Contents of the list as shown: { '': [ungrouped], Obst: [...] } */
const board = (page) => page.$$eval('[data-zone]', (zones) => Object.fromEntries(zones.map((z) => [z.querySelector('h2')?.textContent ?? '', [...z.querySelectorAll('.name')].map((n) => n.textContent)])));
async function waitForBoard(page, expected) {
    let seen;
    for (let i = 0; i < 100; i++) {
        seen = await board(page);
        if (JSON.stringify(seen) === JSON.stringify(expected)) return;
        await new Promise((r) => { setTimeout(r, 50); });
    }
    assert.deepEqual(seen, expected);
}
const middle = (page, selector) => page.$eval(selector, (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, bottom: r.bottom }; });
const grip = (name) => `button[aria-label="${name} verschieben"]`;

test('items can be grouped and moved with finger, mouse and keyboard, live and offline', async () => {
    const anna = await open('/', { user: 'anna', phone: true });
    await app.client().register('ben');
    const list = await anna.api.createList('Gruppiert');
    const url = `/api/lists/${list.id}`;
    await anna.api.post(`${url}/members`, { username: 'ben', role: 'write' });
    for (const name of ['Äpfel', 'Milch', 'Birnen']) await anna.api.addItem(url, name);
    const ben = await open(`/lists/${list.id}`, { user: 'ben' });
    await anna.goto(`${base}/lists/${list.id}`);
    await waitForItem(anna, 'Birnen');

    for (const name of ['Obst', 'Kühlregal']) {
        await clickButton(anna, 'Neue Gruppe');
        await anna.type('dialog input[name=name]', name);
        await clickButton(anna, 'Gruppe anlegen');
        await anna.waitForFunction(() => !document.querySelector('dialog'));
    }
    await waitForBoard(ben, { '': ['Äpfel', 'Milch', 'Birnen'], Obst: [], Kühlregal: [] });

    // Finger: into an empty group
    const drag = async (page, name, y) => {
        const from = await middle(page, grip(name));
        await page.touchscreen.touchStart(from.x, from.y);
        await page.touchscreen.touchMove(from.x, from.y + 10);
        await page.waitForSelector('.drag-ghost');
        await page.touchscreen.touchMove(from.x, y);
        await page.touchscreen.touchEnd();
        await page.waitForFunction(() => !document.querySelector('.drag-ghost, .drop-marker, .dragging'));
    };
    const zone = async (page, name) => middle(page, `[data-zone="${(await anna.api.get(url)).body.list.groups.find((g) => g.name === name).id}"]`);
    await drag(anna, 'Birnen', (await zone(anna, 'Obst')).bottom - 5);
    await waitForBoard(anna, { '': ['Äpfel', 'Milch'], Obst: ['Birnen'], Kühlregal: [] });
    await drag(anna, 'Äpfel', (await middle(anna, grip('Birnen'))).top + 5);
    await waitForBoard(ben, { '': ['Milch'], Obst: ['Äpfel', 'Birnen'], Kühlregal: [] });

    // Mouse, on the other device; Escape cancels
    const start = await middle(ben, grip('Birnen'));
    await ben.mouse.move(start.x, start.y);
    await ben.mouse.down();
    await ben.mouse.move(start.x, (await middle(ben, grip('Äpfel'))).top + 2, { steps: 4 });
    await ben.keyboard.press('Escape');
    await ben.mouse.up();
    await waitForBoard(ben, { '': ['Milch'], Obst: ['Äpfel', 'Birnen'], Kühlregal: [] });
    await ben.mouse.move(start.x, start.y);
    await ben.mouse.down();
    await ben.mouse.move(start.x, (await middle(ben, grip('Äpfel'))).top + 2, { steps: 4 });
    await ben.mouse.up();
    await waitForBoard(anna, { '': ['Milch'], Obst: ['Birnen', 'Äpfel'], Kühlregal: [] });

    // Keyboard: through all groups, the handle keeps the focus
    await ben.focus(grip('Milch'));
    for (const expected of [
        { '': [], Obst: ['Milch', 'Birnen', 'Äpfel'], Kühlregal: [] }, { '': [], Obst: ['Birnen', 'Milch', 'Äpfel'], Kühlregal: [] },
        { '': [], Obst: ['Birnen', 'Äpfel', 'Milch'], Kühlregal: [] }, { '': [], Obst: ['Birnen', 'Äpfel'], Kühlregal: ['Milch'] },
    ]) {
        await ben.keyboard.press('ArrowDown');
        await waitForBoard(ben, expected);
        await ben.waitForFunction((s) => document.activeElement === document.querySelector(s), {}, grip('Milch'));
    }
    await waitForText(ben, 'Milch: Kühlregal, Platz 1 von 1');

    // New items for a group, offline moves are sent later
    await anna.click('button[aria-label="Eintrag in Kühlregal hinzufügen"]');
    await anna.keyboard.type('Butter');
    await anna.keyboard.press('Enter');
    await waitForBoard(ben, { '': [], Obst: ['Birnen', 'Äpfel'], Kühlregal: ['Milch', 'Butter'] });
    await settled(anna);
    await anna.setOfflineMode(true);
    await drag(anna, 'Butter', (await middle(anna, grip('Milch'))).top + 5);
    await waitForBoard(anna, { '': [], Obst: ['Birnen', 'Äpfel'], Kühlregal: ['Butter', 'Milch'] });
    await anna.setOfflineMode(false);
    await waitForBoard(ben, { '': [], Obst: ['Birnen', 'Äpfel'], Kühlregal: ['Butter', 'Milch'] });

    // Checked off items come back to their place, the dialog changes the group as well.
    await toggle(ben, 'Butter');
    await waitForItem(anna, 'Butter', 'Erledigte');
    await reset(anna, 'Butter');
    await waitForBoard(ben, { '': [], Obst: ['Birnen', 'Äpfel'], Kühlregal: ['Butter', 'Milch'] });
    await ben.click('button[aria-label="Butter bearbeiten"]');
    await ben.select('dialog select[name=group]', '');
    await clickButton(ben, 'Speichern');
    await waitForBoard(anna, { '': ['Butter'], Obst: ['Birnen', 'Äpfel'], Kühlregal: ['Milch'] });

    // Order of the groups, deleting one keeps its items
    await ben.click('button[aria-label="Gruppe Kühlregal bearbeiten"]');
    await clickButton(ben, 'Nach oben');
    await waitForBoard(anna, { '': ['Butter'], Kühlregal: ['Milch'], Obst: ['Birnen', 'Äpfel'] });
    await ben.click('button[aria-label="Gruppe Obst bearbeiten"]');
    await clickButton(ben, 'Löschen');
    await waitForText(ben, 'bleiben erhalten');
    await clickButton(ben, 'Gruppe löschen');
    for (let i = 0; i < 60 && 'Obst' in await board(anna); i++) await new Promise((r) => { setTimeout(r, 50); });
    const left = await board(anna);
    assert.deepEqual([Object.keys(left), left[''].toSorted()], [['', 'Kühlregal'], ['Birnen', 'Butter', 'Äpfel']]);

    await anna.api.patch(`${url}/members/${(await anna.api.get(`${url}/members`)).body.members[0].id}`, { role: 'read' });
    await ben.waitForFunction(() => !document.querySelector('.grip, .group-new, .group-head button'));
});

test('offline: the app starts, changes are kept and sent later', async () => {
    const page = await open('/', { user: 'anna' });
    const list = await page.api.createList('Offline');
    await page.api.addItem(`/api/lists/${list.id}`, 'Äpfel');
    await page.goto(`${base}/lists/${list.id}`);
    await waitForItem(page, 'Äpfel');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => navigator.serviceWorker.controller);

    await app.stop();
    try {
        await toggle(page, 'Äpfel');
        await waitForText(page, 'Abgehakt von anna · ');
        await add(page, 'Birnen', '3');
        await waitForText(page, 'Keine Verbindung. 2 Änderungen werden hier gespeichert');

        await page.reload();
        await waitForItem(page, 'Birnen');
        await waitForItem(page, 'Äpfel', 'Erledigte');
        await waitForText(page, 'Keine Verbindung');
        await page.click('a.brand');
        await waitForText(page, 'Offline');
        await page.goto(`${base}/lists/${list.id}`);
        await waitForItem(page, 'Birnen');
    } finally {
        await restartServer();
    }
    const back = Date.now();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await settled(page);
    await page.waitForFunction(() => !document.querySelector('.banner'));
    const { items } = (await page.api.get(`/api/lists/${list.id}`)).body.list;
    assert.deepEqual(items.map((i) => [i.name, i.quantity, i.done]), [['Äpfel', null, true], ['Birnen', '3', false]]);
    assert.ok(new Date(items[0].doneAt) < back, 'the time of checking off, not of sending');
});

test('conflicting offline edits are shown and can be resolved', async () => {
    const page = await open('/', { user: 'anna' });
    const other = page.api;
    const list = await other.createList('Konflikt');
    const url = `/api/lists/${list.id}`;
    const cheese = await other.addItem(url, 'Käse');
    const wine = await other.addItem(url, 'Wein');
    await page.goto(`${base}/lists/${list.id}`);
    await waitForItem(page, 'Käse');

    // The browser is cut off while someone else continues to work.
    await page.setOfflineMode(true);
    await edit(page, 'Käse', 'name', 'Gouda');
    await edit(page, 'Wein', 'name', 'Rotwein');
    await waitForItem(page, 'Rotwein');
    await other.patch(`${url}/items/${cheese.id}`, { name: 'Feta' });
    await other.delete(`${url}/items/${wine.id}`);
    await page.setOfflineMode(false);

    await waitForText(page, '2 Änderungen konnten nicht gespeichert werden.');
    await waitForItem(page, 'Feta');
    await page.reload();
    await waitForText(page, '2 Änderungen konnten nicht gespeichert werden.');
    await clickButton(page, 'Ansehen');
    await waitForText(page, 'Aktuell auf der Liste: Feta');
    await clickButton(page, 'Meine Fassung übernehmen');
    await clickButton(page, 'Neu anlegen');
    await page.waitForFunction(() => !document.querySelector('dialog') && !document.querySelector('.banner'));
    await settled(page);
    assert.deepEqual((await other.get(url)).body.list.items.map((i) => i.name), ['Gouda', 'Rotwein']);
});

test('expired session: changes wait until the same user signs in again', async () => {
    const page = await open('/', { user: 'anna' });
    const list = await page.api.createList('Sitzung');
    await page.goto(`${base}/lists/${list.id}`);
    await page.waitForSelector('.add-form');
    await app.pool.query('DELETE FROM sessions');
    await page.type('.add-form input', 'Nicht verlieren');
    await page.keyboard.press('Enter');
    await waitForText(page, 'Du bist nicht mehr angemeldet');
    await page.waitForSelector('input[name=password]');

    // Another user of the same device must not send the change.
    const login = async (user) => {
        await page.type('input[name=username]', user);
        await page.type('input[name=password]', PASSWORD);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => location.pathname !== '/login');
    };
    await login('ben');
    await page.goto(`${base}/settings`);
    await clickButton(page, 'Abmelden');
    await waitForText(page, 'Einkaufen und abhaken');
    await page.goto(`${base}/login?next=/lists/${list.id}`);
    await page.waitForSelector('input[name=password]');
    await login('anna');
    await waitForItem(page, 'Nicht verlieren');
    await settled(page);
    await page.api.post('/api/auth/login', { username: 'anna', password: PASSWORD });
    assert.equal((await page.api.get(`/api/lists/${list.id}`)).body.list.items[0].name, 'Nicht verlieren');
});

test('share link: guests can edit without an account', async () => {
    const owner = await open('/', { user: 'anna' });
    const list = await owner.api.createList('Party');
    await owner.goto(`${base}/lists/${list.id}?share`);
    await owner.waitForSelector('dialog input[value=public]');
    await owner.click('dialog input[value=public]');
    const link = await (await owner.waitForSelector('input[aria-label=Freigabelink]')).evaluate((i) => new Promise((resolve) => {
        const check = () => (/\/s\/.{43}$/.test(document.querySelector('input[aria-label=Freigabelink]').value) ? resolve(document.querySelector('input[aria-label=Freigabelink]').value) : setTimeout(check, 30));
        check(i);
    }));
    await owner.keyboard.press('Escape');

    const guest = await open(new URL(link).pathname, { phone: true });
    await guest.waitForSelector('.add-form');
    await add(guest, 'Luftballons');
    await waitForItem(owner, 'Luftballons');
    await add(owner, 'Kuchen');
    await waitForItem(guest, 'Kuchen');
    assert.equal(await guest.$('button[aria-label="Liste teilen"]'), null);

    await toggle(guest, 'Kuchen');
    for (const page of [guest, owner]) await page.waitForFunction(() => /Abgehakt von Gast · \d\d\.\d\d\.\d{4},\s\d\d:\d\d/.test(document.body.innerText));
    await toggle(owner, 'Luftballons');
    await waitForText(owner, 'Abgehakt von anna · ');
    await waitForText(guest, 'Abgehakt · ');

    // Nothing happens without confirming
    await toggle(guest, 'Kuchen');
    await waitForText(guest, 'Eintrag zurücksetzen?');
    await clickButton(guest, 'Abbrechen');
    await guest.waitForFunction(() => !document.querySelector('dialog'));
    assert.deepEqual((await names(guest, 'Erledigte')).toSorted(), ['Kuchen', 'Luftballons']);
    assert.ok(await guest.$$eval('.item input', (boxes) => boxes.every((b) => b.checked)), 'still checked');
    await reset(guest, 'Kuchen');
    for (const page of [guest, owner]) {
        await waitForItem(page, 'Kuchen');
        await waitForText(page, 'Zurückgesetzt von Gast · ');
    }
    await reset(owner, 'Luftballons');
    await waitForText(owner, 'Zurückgesetzt von anna · ');
    await waitForText(guest, 'Zurückgesetzt · ');
    assert.ok(!(await guest.evaluate(() => document.body.innerText)).includes('anna'), 'guests see no names');

    await owner.api.patch(`/api/lists/${list.id}`, { visibility: 'private' });
    await waitForText(guest, 'Dieser Freigabelink ist ungültig');
});

test('list contents are never interpreted as HTML', async () => {
    const page = await open('/', { user: 'anna' });
    const nasty = '<img src=x onerror="document.title=\'pwned\'"><b>fett</b>';
    const list = await page.api.createList(nasty, 'private', { description: nasty });
    await page.api.addItem(`/api/lists/${list.id}`, nasty, '<i>1</i>');
    await page.reload();
    await waitForText(page, nasty);
    await page.goto(`${base}/lists/${list.id}`);
    await waitForItem(page, nasty);
    assert.equal(await page.$('main b, main i:not(.progress i), main img'), null);
    assert.ok(!(await page.title()).startsWith('pwned'));
});

test('delete can be undone, done items can be cleared', async () => {
    const page = await open('/', { user: 'anna' });
    const list = await page.api.createList('Löschen');
    await page.goto(`${base}/lists/${list.id}`);
    await page.waitForSelector('.add-form');
    for (const n of ['A1', 'B2', 'C3']) await add(page, n);
    await page.click('button[aria-label="B2 bearbeiten"]');
    await clickButton(page, 'Löschen');
    await waitForText(page, '„B2“ gelöscht');
    assert.deepEqual(await names(page), ['A1', 'C3']);
    await clickButton(page, 'Rückgängig');
    await waitForItem(page, 'B2');
    await toggle(page, 'A1');
    await toggle(page, 'C3');
    await waitForText(page, 'Erledigt (2)');
    await clickButton(page, 'Alle löschen');
    await waitForText(page, '2 Einträge gelöscht');
    assert.deepEqual([await names(page), await names(page, 'Erledigte')], [['B2'], []]);
    const onServer = async () => (await page.api.get(`/api/lists/${list.id}`)).body.list.items.map((i) => i.name).join();
    for (let i = 0; i < 50 && (await onServer()) !== 'B2'; i++) await new Promise((r) => { setTimeout(r, 50); });
    assert.equal(await onServer(), 'B2');
});

test('administration: create, lock and delete an account, edit a foreign list', async () => {
    const anna = await open('/', { user: 'anna' });
    await anna.goto(`${base}/admin`);
    await waitForText(anna, 'Diese Seite gibt es nicht');
    assert.equal(await anna.$('a[href="/admin"]'), null);

    const page = await open('/', { user: 'chef', phone: true });
    await app.pool.query("UPDATE users SET is_admin = 1 WHERE username = 'chef'");
    await page.reload();
    await (await page.waitForSelector('a[href="/admin"]')).click();
    await clickButton(page, 'Neues Konto');
    await page.type('dialog input[name=username]', 'clara');
    await clickButton(page, 'Konto anlegen');
    const password = await (await page.waitForSelector('dialog input[aria-label=Passwort]')).evaluate((i) => i.value);
    await clickButton(page, 'Fertig');
    const clara = app.client();
    assert.equal((await clara.post('/api/auth/login', { username: 'clara', password })).status, 200);
    const list = await clara.createList('Claras Liste');

    const manage = async (option) => {
        await (await page.waitForSelector('button[aria-label="clara verwalten"]')).click();
        await (await page.waitForSelector(`dialog ::-p-xpath(.//button[.//b[text()="${option}"]])`)).click();
    };
    await manage('Sperren');
    await waitForText(page, 'Gesperrt');
    assert.equal((await clara.get('/api/lists')).status, 401);
    await manage('Entsperren');
    await page.waitForFunction(() => !document.querySelector('.tag.danger'));

    await page.click('.tabs a[href="/admin/lists"]');
    await page.type('input[type=search]', 'clara');
    await page.waitForFunction(() => document.querySelectorAll('.rows li').length === 1);
    await page.click('.rows a');
    await waitForText(page, 'Du bearbeitest als Admin die Liste von clara.');
    await add(page, 'Vom Admin');
    await settled(page);
    // Changes by others show up live in a foreign list as well.
    await clara.post('/api/auth/login', { username: 'clara', password });
    await clara.addItem(`/api/lists/${list.id}`, 'Von Clara');
    await waitForItem(page, 'Von Clara');
    await page.click('a[aria-label="Zurück zur Übersicht"]');
    await page.waitForFunction(() => location.pathname === '/admin/lists');

    await page.click('.tabs a[href="/admin"]');
    await manage('Konto löschen');
    await waitForText(page, '1 Liste wird mitgelöscht');
    await clickButton(page, 'Konto löschen');
    await waitForText(page, 'clara wurde gelöscht');
    assert.equal((await clara.post('/api/auth/login', { username: 'clara', password })).status, 401);
});

test('installable as an app, no horizontal scrolling on small phones', async () => {
    const page = await open('/', { user: 'anna' });
    await app.pool.query("UPDATE users SET is_admin = 1 WHERE username = 'anna'");
    await page.evaluate(() => navigator.serviceWorker.ready);
    const cdp = await page.createCDPSession();
    const manifest = await cdp.send('Page.getAppManifest');
    assert.deepEqual(manifest.errors, []);
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    assert.deepEqual(installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), []);

    const list = await page.api.createList('Donaudampfschifffahrtsgesellschaftskapitänsmütze', 'public');
    await page.api.addItem(`/api/lists/${list.id}`, 'x'.repeat(120), 'y'.repeat(50));
    await page.api.post(`/api/lists/${list.id}/groups`, { name: 'G'.repeat(60) });
    await page.setViewport({ width: 320, height: 568, isMobile: true, hasTouch: true });
    for (const url of ['/', `/lists/${list.id}`, `/lists/${list.id}?share`, '/settings', '/admin', '/admin/lists', '/nope']) {
        await page.goto(base + url);
        await new Promise((r) => { setTimeout(r, 300); });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320), url);
        const small = await page.$$eval('button, main a.button, nav a, select, .item label', (els) => els.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 80)));
        assert.deepEqual(small, [], `touch targets on ${url}`);
    }
});

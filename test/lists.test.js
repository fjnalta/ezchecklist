'use strict';

const { test, before, after, beforeEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { resetDatabase, startApp, randomUUID, CAPTCHA, PASSWORD } = require('./helper');

let app;
const c = {};
before(async () => {
    await resetDatabase();
    app = await startApp();
    for (const name of ['owner', 'writer', 'reader', 'stranger']) {
        c[name] = app.client();
        assert.equal((await c[name].register(name)).status, 201);
    }
    c.guest = app.client();
});
after(() => app.stop());

const idOf = async (listId, username) => (await c.owner.get(`/api/lists/${listId}/members`)).body.members.find((m) => m.username === username).id;

/** List of "owner" with one member per role and one item */
async function sharedList(name = 'Einkauf') {
    const list = await c.owner.createList(name);
    await c.owner.post(`/api/lists/${list.id}/members`, { username: 'writer', role: 'write' });
    await c.owner.post(`/api/lists/${list.id}/members`, { username: 'reader', role: 'read' });
    const item = await c.owner.addItem(`/api/lists/${list.id}`, 'Milch', '1 l');
    return { list, item, base: `/api/lists/${list.id}` };
}

describe('lists', () => {
    test('create, read, edit and delete', async () => {
        const list = await c.owner.createList('  Wochen­einkauf  '.replace('­', ''), 'private', { description: 'Zeile 1\nZeile 2' });
        assert.equal(list.name, 'Wocheneinkauf');
        assert.equal(list.description, 'Zeile 1\nZeile 2');
        assert.equal(list.owner, 'owner');
        assert.equal(list.role, 'owner');
        assert.equal(list.visibility, 'private');
        assert.ok(Date.now() - new Date(list.createdAt) < 10000, 'creation date in UTC');

        const edited = await c.owner.patch(`/api/lists/${list.id}`, { name: 'Neu', description: '' });
        assert.equal(edited.body.list.name, 'Neu');
        assert.equal(edited.body.list.description, null);
        const overview = await c.owner.get('/api/lists');
        assert.equal(overview.body.lists.find((l) => l.id === list.id).name, 'Neu');

        assert.equal((await c.owner.delete(`/api/lists/${list.id}`)).status, 204);
        assert.equal((await c.owner.get(`/api/lists/${list.id}`)).status, 404);
    });

    test('input is validated and limited', async () => {
        for (const body of [{}, { name: '' }, { name: '   ' }, { name: 'x'.repeat(101) }, { name: 5 }, { name: 'a', description: 'x'.repeat(1001) },
            { name: 'a', visibility: 'secret' }, { name: 'a', ownerId: randomUUID() }, { name: 'a\u202eb' }]) {
            assert.equal((await c.owner.post('/api/lists', body)).status, 400, JSON.stringify(body).slice(0, 60));
        }
        assert.equal((await c.owner.post('/api/lists', { name: 'a', description: 'x'.repeat(40000) })).status, 413);
    });

    test('HTML and SQL in names are stored as plain text', async () => {
        const nasty = `<img src=x onerror=alert(1)>'; DROP TABLE users; -- 🛒`;
        const list = await c.owner.createList(nasty);
        assert.equal((await c.owner.get(`/api/lists/${list.id}`)).body.list.name, nasty);
        assert.ok((await c.owner.get('/api/session')).body.user);
        for (const id of ["' OR 1=1 --", '../users', '%00', randomUUID()]) {
            assert.equal((await c.owner.get(`/api/lists/${encodeURIComponent(id)}`)).status, 404);
        }
    });
});

describe('items', () => {
    let list;
    let base;
    beforeEach(async () => {
        list = await c.owner.createList('Items');
        base = `/api/lists/${list.id}`;
    });

    test('create, edit, check off and delete', async () => {
        const item = await c.owner.addItem(base, 'Mehl', '500 g');
        assert.deepEqual([item.name, item.quantity, item.done], ['Mehl', '500 g', false]);
        const { body } = await c.owner.patch(`${base}/items/${item.id}`, { done: true, quantity: null });
        assert.deepEqual([body.item.name, body.item.quantity, body.item.done], ['Mehl', null, true]);
        const overview = (await c.owner.get('/api/lists')).body.lists.find((l) => l.id === list.id);
        assert.deepEqual([overview.total, overview.done], [1, 1]);
        assert.equal((await c.owner.delete(`${base}/items/${item.id}`)).status, 200);
        assert.equal((await c.owner.get(base)).body.list.items.length, 0);
    });

    test('keep their order', async () => {
        for (const n of ['1', '2', '3', '4', '5']) await c.owner.addItem(base, n);
        assert.deepEqual((await c.owner.get(base)).body.list.items.map((i) => i.name), ['1', '2', '3', '4', '5']);
    });

    test('repeating a request has no additional effect', async () => {
        const body = { id: randomUUID(), name: 'Eier', quantity: '6' };
        assert.equal((await c.owner.post(`${base}/items`, body)).status, 201);
        assert.equal((await c.owner.post(`${base}/items`, body)).status, 200);
        const before2 = (await c.owner.get(base)).body.list;
        assert.equal(before2.items.length, 1);
        await c.owner.patch(`${base}/items/${body.id}`, { done: false });
        assert.equal((await c.owner.get(base)).body.list.version, before2.version, 'no change, no new version');
        assert.equal((await c.owner.delete(`${base}/items/${body.id}`)).status, 200);
        assert.equal((await c.owner.delete(`${base}/items/${body.id}`)).status, 200);
    });

    test('invalid input is rejected', async () => {
        const id = randomUUID();
        for (const body of [{ id }, { id, name: '' }, { name: 'a' }, { id: 'x', name: 'a' }, { id, name: 'x'.repeat(201) },
            { id, name: 'a', quantity: 'x'.repeat(51) }, { id, name: 'a', done: 'yes' }, { id, name: 'a', extra: 1 }]) {
            assert.equal((await c.owner.post(`${base}/items`, body)).status, 400, JSON.stringify(body).slice(0, 60));
        }
    });

    test('an item is only reachable through its own list', async () => {
        const other = await c.owner.createList('Andere');
        const item = await c.owner.addItem(base, 'Hier');
        const wrong = `/api/lists/${other.id}/items/${item.id}`;
        assert.equal((await c.owner.patch(wrong, { name: 'x' })).status, 404);
        await c.owner.delete(wrong);
        assert.equal((await c.owner.post(`/api/lists/${other.id}/items`, { id: item.id, name: 'x' })).status, 409);
        assert.equal((await c.owner.get(base)).body.list.items[0].name, 'Hier');
    });
});

describe('permissions', () => {
    test('every operation is checked for every role', async () => {
        const matrix = [
            // [operation, owner, writer, reader, stranger, guest]
            ['GET list', (u, s) => u.get(s.base), [200, 200, 200, 404, 401]],
            ['POST item', (u, s) => u.post(`${s.base}/items`, { id: randomUUID(), name: 'x' }), [201, 201, 403, 404, 401]],
            ['PATCH item', (u, s) => u.patch(`${s.base}/items/${s.item.id}`, { done: true }), [200, 200, 403, 404, 401]],
            ['DELETE item', (u, s) => u.delete(`${s.base}/items/${s.item.id}`), [200, 200, 403, 404, 401]],
            ['PATCH list', (u, s) => u.patch(s.base, { name: 'x' }), [200, 403, 403, 404, 401]],
            ['PATCH visibility', (u, s) => u.patch(s.base, { visibility: 'public' }), [200, 403, 403, 404, 401]],
            ['POST share-link', (u, s) => u.post(`${s.base}/share-link`), [400, 403, 403, 404, 401]],
            ['GET members', (u, s) => u.get(`${s.base}/members`), [200, 403, 403, 404, 401]],
            ['POST member', (u, s) => u.post(`${s.base}/members`, { username: 'stranger', role: 'read' }), [201, 403, 403, 404, 401]],
            ['PATCH member', (u, s) => u.patch(`${s.base}/members/${s.readerId}`, { role: 'write' }), [200, 403, 403, 404, 401]],
            ['DELETE other member', (u, s) => u.delete(`${s.base}/members/${s.readerId}`), [204, 403, null, 404, 401]],
            ['DELETE list', (u, s) => u.delete(s.base), [204, 403, 403, 404, 401]],
        ];
        const s = await sharedList();
        s.readerId = await idOf(s.list.id, 'reader');
        const roles = ['owner', 'writer', 'reader', 'stranger', 'guest'];
        for (const [name, run, expected] of matrix) {
            // least privileged first, so that nothing has been changed when a denial is checked
            for (let i = roles.length - 1; i > 0; i--) {
                if (expected[i] === null || expected[i] < 400) continue;
                assert.equal((await run(c[roles[i]], s)).status, expected[i], `${name} as ${roles[i]}`);
            }
        }
        const after2 = (await c.owner.get(s.base)).body.list;
        assert.deepEqual([after2.name, after2.visibility, after2.items.length, after2.items[0].done], ['Einkauf', 'shared', 1, false], 'denied operations changed nothing');

        for (const [name, run, expected] of matrix) {
            const fresh = await sharedList();
            fresh.readerId = await idOf(fresh.list.id, 'reader');
            for (let i = 0; i < 3; i++) {
                if (expected[i] >= 400 || expected[i] === null || (i > 0 && name.startsWith('DELETE') && name !== 'DELETE item')) continue;
                assert.equal((await run(c[roles[i]], fresh)).status, expected[i], `${name} as ${roles[i]}`);
                if (name === 'DELETE list') break;
            }
            if (expected[0] === 400) assert.equal((await run(c.owner, fresh)).status, 400, name);
        }
    });

    test('members see the list, but neither the share link nor other members', async () => {
        const { base, list } = await sharedList();
        await c.owner.patch(base, { visibility: 'public' });
        assert.ok((await c.owner.get(base)).body.list.shareToken);
        assert.equal('shareToken' in (await c.reader.get(base)).body.list, false);
        const inOverview = (await c.reader.get('/api/lists')).body.lists.find((l) => l.id === list.id);
        assert.equal(inOverview.role, 'read');
        assert.equal('shareToken' in inOverview, false);
        assert.equal((await c.stranger.get('/api/lists')).body.lists.some((l) => l.id === list.id), false);
    });

    test('the owner can change and revoke permissions at any time', async () => {
        const { base, list } = await sharedList();
        const readerId = await idOf(list.id, 'reader');
        await c.owner.patch(`${base}/members/${readerId}`, { role: 'write' });
        assert.equal((await c.reader.post(`${base}/items`, { id: randomUUID(), name: 'Brot' })).status, 201);
        await c.owner.delete(`${base}/members/${readerId}`);
        assert.equal((await c.reader.get(base)).status, 404);
        assert.equal((await c.reader.post(`${base}/items`, { id: randomUUID(), name: 'Brot' })).status, 404);
    });

    test('members can leave a list themselves', async () => {
        const { base, list } = await sharedList();
        const readerId = await idOf(list.id, 'reader');
        assert.equal((await c.reader.delete(`${base}/members/${readerId}`)).status, 204);
        assert.equal((await c.reader.get(base)).status, 404);
    });

    test('inviting turns a private list into a shared one, "private" removes members only on confirmation', async () => {
        const { base } = await sharedList();
        assert.equal((await c.owner.get(base)).body.list.visibility, 'shared');
        const refused = await c.owner.patch(base, { visibility: 'private' });
        assert.equal(refused.body.error.code, 'HAS_MEMBERS');
        assert.equal(refused.body.error.members, 2);
        assert.equal((await c.writer.get(base)).status, 200);
        assert.equal((await c.owner.patch(base, { visibility: 'private', removeMembers: true })).body.list.visibility, 'private');
        assert.equal((await c.writer.get(base)).status, 404);
    });

    test('invalid invitations', async () => {
        const { base } = await sharedList();
        const invite = (username, role = 'read') => c.owner.post(`${base}/members`, { username, role });
        assert.equal((await invite('nobody-here')).body.error.code, 'USER_NOT_FOUND');
        assert.equal((await invite('owner')).body.error.code, 'IS_OWNER');
        assert.equal((await invite('stranger', 'owner')).status, 400);
        const again = await invite('reader', 'write');
        assert.equal(again.body.members.filter((m) => m.username === 'reader').length, 1, 'inviting twice updates the role');
    });
});

describe('who checked an item off', () => {
    const doneBy = async (client, base) => (await client.get(base)).body.list.items.map((i) => i.doneBy);

    test('is recorded for the person who did it and forgotten when the item is open again', async () => {
        const { base, item } = await sharedList();
        const url = `${base}/items/${item.id}`;
        assert.equal(item.doneBy, null);
        assert.equal((await c.writer.patch(url, { done: true })).body.item.doneBy, 'writer');
        await c.owner.patch(url, { done: true });
        await c.owner.patch(url, { name: 'Hafermilch', position: 9, done: true });
        for (const client of [c.owner, c.writer, c.reader]) assert.deepEqual(await doneBy(client, base), ['writer'], 'editing and repeating change nothing');
        assert.equal((await c.owner.patch(url, { done: false })).body.item.doneBy, null);
        assert.equal((await c.owner.patch(url, { done: true })).body.item.doneBy, 'owner');
    });

    test('resetting is recorded the same way, until the item is checked off again', async () => {
        const { base, item } = await sharedList();
        const url = `${base}/items/${item.id}`;
        const last = ({ body }) => [body.item.doneBy, body.item.doneAt !== null, body.item.resetBy, body.item.resetByGuest, body.item.resetAt !== null];
        assert.deepEqual([item.resetBy, item.resetByGuest, item.resetAt], [null, false, null], 'a new item has not been reset');
        assert.equal((await c.owner.patch(url, { done: false })).body.item.resetAt, null, 'nothing to reset');
        await c.owner.patch(url, { done: true });
        assert.deepEqual(last(await c.writer.patch(url, { done: false })), [null, false, 'writer', false, true]);
        await c.owner.patch(url, { done: false });
        assert.deepEqual(last(await c.owner.patch(url, { quantity: '2 l' })), [null, false, 'writer', false, true], 'editing and repeating change nothing');
        assert.deepEqual(last(await c.owner.patch(url, { done: true })), ['owner', true, null, false, false]);
        const resetAt = '2026-01-02T03:04:05.678Z';
        assert.equal((await c.owner.patch(url, { done: false, resetAt })).body.item.resetAt, resetAt);
        assert.equal((await c.owner.patch(url, { done: false, resetAt: 'yesterday' })).status, 400);
        assert.equal((await c.owner.patch(url, { done: true, resetBy: 'writer' })).status, 400);

        const { shareToken } = (await c.owner.patch(base, { visibility: 'public' })).body.list;
        const shared = `/api/shared/${shareToken}/items/${item.id}`;
        const seen = await c.guest.patch(shared, { quantity: '3 l' });
        assert.ok(!('resetBy' in seen.body.item) && seen.body.item.resetAt === resetAt, 'guests see no names');
        await c.guest.patch(shared, { done: true });
        await c.guest.patch(shared, { done: false });
        assert.deepEqual(last(await c.owner.patch(url, { quantity: '4 l' })), [null, false, null, true, true]);
    });

    test('the time is that of the device, but never in the future', async () => {
        const { base, item } = await sharedList();
        const url = `${base}/items/${item.id}`;
        const near = (value) => Math.abs(Date.now() - new Date(value)) < 10000;
        assert.equal(item.doneAt, null);
        assert.ok(near((await c.writer.patch(url, { done: true })).body.item.doneAt), 'now, if the client does not say');
        assert.equal((await c.writer.patch(url, { done: false })).body.item.doneAt, null);
        const doneAt = '2026-01-02T03:04:05.678Z'; // checked off offline
        assert.equal((await c.writer.patch(url, { done: true, doneAt })).body.item.doneAt, doneAt);
        await c.owner.patch(url, { done: true, doneAt: new Date().toISOString() });
        assert.equal((await c.owner.patch(url, { quantity: '2 l' })).body.item.doneAt, doneAt, 'editing and repeating change nothing');
        await c.owner.patch(url, { done: false });
        assert.ok(near((await c.owner.patch(url, { done: true, doneAt: '2099-01-01T00:00:00Z' })).body.item.doneAt));
        for (const wrong of ['yesterday', '2026-13-01T00:00:00Z', '2026-01-01', 5, null]) {
            assert.equal((await c.owner.patch(url, { done: true, doneAt: wrong })).status, 400, String(wrong));
        }
    });

    test('cannot be chosen by the client, restored items have nobody', async () => {
        const { base, item } = await sharedList();
        assert.equal((await c.writer.patch(`${base}/items/${item.id}`, { done: true, doneBy: 'owner' })).status, 400);
        const restored = await c.writer.post(`${base}/items`, { id: randomUUID(), name: 'Brot', done: true });
        assert.deepEqual([restored.body.item.done, restored.body.item.doneBy, restored.body.item.doneByGuest, restored.body.item.doneAt], [true, null, false, null]);
    });

    test('guests see no names and are recorded as guests', async () => {
        const { base, item } = await sharedList();
        await c.owner.patch('/api/auth/profile', { displayName: 'Die Chefin' });
        try {
            await c.owner.patch(`${base}/items/${item.id}`, { done: true });
            const { shareToken } = (await c.owner.patch(base, { visibility: 'public' })).body.list;
            const shared = `/api/shared/${shareToken}`;
            const url = `${shared}/items/${item.id}`;
            const answers = [
                await c.guest.get(shared), await c.guest.patch(url, { done: true }), await c.guest.patch(url, { quantity: '3 l' }),
                await c.guest.patch(url, { name: 'x', expected: { name: 'y' } }), await c.guest.post(`${shared}/items`, { id: item.id, name: 'x' }),
            ];
            assert.deepEqual(answers.map((r) => r.status), [200, 200, 200, 409, 200]);
            for (const { text } of answers) assert.ok(!/"doneBy"|Chefin/.test(text), text);
            assert.deepEqual(await doneBy(c.owner, base), ['Die Chefin']);
            await c.guest.patch(url, { done: false });
            await c.guest.patch(url, { done: true });
            const [seen] = (await c.owner.get(base)).body.list.items;
            assert.deepEqual([seen.doneBy, seen.doneByGuest, Boolean(seen.doneAt)], [null, true, true]);
            assert.equal((await c.owner.patch(`${base}/items/${item.id}`, { done: false })).body.item.doneByGuest, false);
        } finally {
            await c.owner.patch('/api/auth/profile', { displayName: 'owner' });
        }
    });

    test('deleting the account keeps the item', async () => {
        const { base, item } = await sharedList();
        const leaver = app.client();
        await leaver.register('leaver');
        await c.owner.post(`${base}/members`, { username: 'leaver', role: 'write' });
        await leaver.patch(`${base}/items/${item.id}`, { done: true });
        assert.deepEqual(await doneBy(c.owner, base), ['leaver']);
        await app.pool.query("DELETE FROM users WHERE username = 'leaver'");
        const [left] = (await c.owner.get(base)).body.list.items;
        assert.deepEqual([left.name, left.done, left.doneBy, left.doneByGuest, Boolean(left.doneAt)], ['Milch', true, null, false, true], 'not mistaken for a guest');
    });
});

describe('public share links', () => {
    test('guests can read and edit without an account', async () => {
        const list = await c.owner.createList('Party', 'public');
        assert.match(list.shareToken, /^[A-Za-z0-9_-]{43}$/);
        const base = `/api/shared/${list.shareToken}`;
        const item = await c.guest.addItem(base, 'Chips', '3');
        assert.equal((await c.guest.patch(`${base}/items/${item.id}`, { done: true })).status, 200);
        const seen = (await c.guest.get(base)).body.list;
        assert.equal(seen.role, 'link');
        assert.equal('shareToken' in seen, false);
        assert.equal('owner' in seen, false, 'names stay private');
        assert.equal(seen.items[0].done, true);
        assert.equal((await c.guest.delete(`${base}/items/${item.id}`)).status, 200);
    });

    test('the link gives no access to administration or other lists', async () => {
        const list = await c.owner.createList('Öffentlich', 'public');
        const secret = await c.owner.createList('Privat');
        const secretItem = await c.owner.addItem(`/api/lists/${secret.id}`, 'Geheim');
        const base = `/api/shared/${list.shareToken}`;
        for (const res of [
            await c.guest.patch(base, { name: 'x' }), await c.guest.delete(base), await c.guest.get(`${base}/members`),
            await c.guest.patch(`${base}/items/${secretItem.id}`, { name: 'x' }), await c.guest.get(`/api/shared/${secret.id}`),
        ]) assert.equal(res.status, 404);
        await c.guest.delete(`${base}/items/${secretItem.id}`);
        assert.equal((await c.owner.get(`/api/lists/${secret.id}`)).body.list.items[0].name, 'Geheim');
        assert.equal((await c.stranger.get(`/api/lists/${list.id}`)).status, 404, 'knowing the id is not enough');
        assert.equal(secret.shareToken, null);
    });

    test('tokens are unique, case-sensitive and invalid once revoked', async () => {
        const lists = await Promise.all(Array.from({ length: 10 }, (_, i) => c.owner.createList(`P${i}`, 'public')));
        assert.equal(new Set(lists.map((l) => l.shareToken)).size, 10);
        const [list] = lists;
        const swapped = list.shareToken.replace(/[a-zA-Z]/, (ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()));
        assert.equal((await c.guest.get(`/api/shared/${swapped}`)).status, 404);

        const rotated = (await c.owner.post(`/api/lists/${list.id}/share-link`)).body.list;
        assert.equal((await c.guest.get(`/api/shared/${list.shareToken}`)).status, 404);
        assert.equal((await c.guest.get(`/api/shared/${rotated.shareToken}`)).status, 200);

        await c.owner.patch(`/api/lists/${list.id}`, { visibility: 'private' });
        assert.equal((await c.guest.get(`/api/shared/${rotated.shareToken}`)).status, 404);
        const again = (await c.owner.patch(`/api/lists/${list.id}`, { visibility: 'public' })).body.list;
        assert.notEqual(again.shareToken, rotated.shareToken, 'old links never come back to life');
    });
});

describe('display names', () => {
    const rename = (client, displayName) => client.patch('/api/auth/profile', { displayName });

    test('new accounts choose one or get their username, the login still uses the username', async () => {
        const register = async (body) => {
            const guest = app.client();
            const { id } = (await guest.get('/api/captcha')).body;
            return guest.post('/api/auth/register', { password: PASSWORD, captchaId: id, captchaAnswer: CAPTCHA, ...body });
        };
        assert.equal((await register({ username: 'plain', displayName: '' })).body.user.displayName, 'plain');
        const { user } = (await register({ username: 'fancy', displayName: '  Jörg   der Große 🦥 ' })).body;
        assert.deepEqual([user.username, user.displayName], ['fancy', 'Jörg der Große 🦥']);
        assert.equal((await register({ username: 'other', displayName: 'x'.repeat(51) })).body.error.field, 'displayName');
        const login = (username) => app.client().post('/api/auth/login', { username, password: PASSWORD });
        assert.equal((await login('fancy')).body.user.displayName, user.displayName);
        assert.equal((await login(user.displayName)).status, 401);
    });

    test('a new name shows up in lists and members, but not for guests', async () => {
        const { list, base } = await sharedList();
        const res = await rename(c.owner, 'Die Chefin');
        assert.equal(res.status, 200);
        assert.deepEqual([res.body.user.username, res.body.user.displayName], ['owner', 'Die Chefin']);
        await rename(c.reader, 'Die Chefin'); // not unique on purpose
        try {
            assert.equal((await c.owner.get('/api/session')).body.user.displayName, 'Die Chefin');
            const seen = await c.writer.get(base);
            assert.equal(seen.body.list.owner, 'Die Chefin');
            assert.ok(!seen.text.includes('"owner":"owner"'), 'the login name stays hidden');
            assert.equal((await c.writer.get('/api/lists')).body.lists.find((l) => l.id === list.id).owner, 'Die Chefin');
            const { members } = (await c.owner.get(`${base}/members`)).body;
            assert.deepEqual(members.map((m) => [m.displayName, m.username]), [['Die Chefin', 'reader'], ['writer', 'writer']]);
            const { shareToken } = (await c.owner.patch(base, { visibility: 'public' })).body.list;
            assert.ok(!(await c.guest.get(`/api/shared/${shareToken}`)).text.includes('Chefin'));
        } finally {
            await rename(c.owner, 'owner');
            await rename(c.reader, 'reader');
        }
    });

    test('invalid names are refused, only the own account can be changed', async () => {
        for (const name of ['', '   ', 'x'.repeat(51), 'a\u202eb', '\u200b\u200b', 5, null, undefined, ['x']]) {
            const { status, body } = await rename(c.owner, name);
            assert.deepEqual([status, body.error.field], [400, 'displayName'], JSON.stringify(name));
        }
        assert.equal((await c.owner.patch('/api/auth/profile', { displayName: 'x', username: 'y' })).status, 400);
        assert.equal((await rename(c.guest, 'x')).status, 401);
        assert.equal((await c.owner.get('/api/session')).body.user.displayName, 'owner');
    });
});

describe('groups', () => {
    const groupNames = (list) => list.groups.map((g) => g.name);
    const addGroup = async (client, base, name) => (await client.post(`${base}/groups`, { name })).body.list.groups.at(-1);

    test('create, rename, reorder and delete, the items stay', async () => {
        const { base, item } = await sharedList();
        const [fruit, bread] = [await addGroup(c.owner, base, ' Obst '), await addGroup(c.writer, base, 'Brot')];
        const renamed = await c.owner.patch(`${base}/groups/${fruit.id}`, { name: 'Obst & Gemüse' });
        assert.deepEqual(groupNames(renamed.body.list), ['Obst & Gemüse', 'Brot']);

        await addGroup(c.owner, base, 'Neu dazu');
        const reordered = await c.owner.request('PUT', `${base}/groups/order`, { ids: [bread.id, randomUUID(), bread.id, fruit.id] });
        assert.deepEqual(groupNames(reordered.body.list), ['Brot', 'Obst & Gemüse', 'Neu dazu'], 'unknown ones are ignored, missing ones follow');

        await c.owner.patch(`${base}/items/${item.id}`, { groupId: fruit.id });
        const { list } = (await c.owner.delete(`${base}/groups/${fruit.id}`)).body;
        assert.deepEqual([groupNames(list), list.items.map((i) => [i.name, i.groupId])], [['Brot', 'Neu dazu'], [['Milch', null]]]);
        const again = await c.owner.delete(`${base}/groups/${fruit.id}`);
        assert.deepEqual([again.status, again.body.list.version], [200, list.version]);
        assert.equal((await c.owner.patch(`${base}/groups/${fruit.id}`, { name: 'x' })).body.error.code, 'GROUP_NOT_FOUND');
    });

    test('items keep the order they are given', async () => {
        const list = await c.owner.createList('Reihenfolge');
        const base = `/api/lists/${list.id}`;
        const [a, b, d] = [await c.owner.addItem(base, 'a'), await c.owner.addItem(base, 'b'), await c.owner.addItem(base, 'd')];
        const order = async () => (await c.owner.get(base)).body.list.items.map((i) => i.name).join('');
        assert.equal((await c.owner.patch(`${base}/items/${d.id}`, { position: (a.position + b.position) / 2 })).status, 200);
        assert.equal(await order(), 'adb');
        const tiny = 1.0000000000000002;
        assert.equal((await c.owner.patch(`${base}/items/${d.id}`, { position: tiny })).body.item.position, tiny, 'stored without rounding');

        const group = await addGroup(c.owner, base, 'G');
        const moved = (await c.owner.patch(`${base}/items/${a.id}`, { groupId: group.id })).body;
        assert.deepEqual([moved.item.groupId, moved.item.position], [group.id, 1]);
        assert.equal((await c.owner.patch(`${base}/items/${a.id}`, { groupId: group.id })).body.version, moved.version, 'no change, no new version');
        const created = await c.owner.post(`${base}/items`, { id: randomUUID(), name: 'e', groupId: group.id });
        assert.deepEqual([created.body.item.groupId, created.body.item.position], [group.id, 2]);
        const back = await c.owner.patch(`${base}/items/${a.id}`, { groupId: null, position: 0.5 });
        assert.deepEqual([back.body.item.groupId, back.body.item.position], [null, 0.5]);
        // Moving and editing at the same time do not get in each other's way.
        const edited = await c.owner.patch(`${base}/items/${a.id}`, { name: 'A', expected: { name: 'a' } });
        assert.deepEqual([edited.body.item.name, edited.body.item.position], ['A', 0.5]);
    });

    test('permissions: writers and share links, but not readers and strangers', async () => {
        const { base } = await sharedList();
        const { shareToken } = (await c.owner.patch(base, { visibility: 'public' })).body.list;
        const group = await addGroup(c.owner, base, 'G');
        const requests = [['POST', '/groups', { name: 'x' }], ['PATCH', `/groups/${group.id}`, { name: 'x' }], ['PUT', '/groups/order', { ids: [] }], ['DELETE', `/groups/${group.id}`]];
        for (const [method, path, body] of requests) {
            assert.equal((await c.reader.request(method, base + path, body)).status, 403, `reader ${method}`);
            assert.equal((await c.stranger.request(method, base + path, body)).status, 404, `stranger ${method}`);
            assert.equal((await c.guest.request(method, base + path, body)).status, 401, `guest ${method}`);
        }
        assert.deepEqual(groupNames((await c.reader.get(base)).body.list), ['G']);
        const viaLink = await c.guest.post(`/api/shared/${shareToken}/groups`, { name: 'Vom Gast' });
        assert.deepEqual([viaLink.status, viaLink.body.list.role, groupNames(viaLink.body.list)], [201, 'link', ['G', 'Vom Gast']]);
    });

    test('groups of other lists are out of reach', async () => {
        const [one, two] = [await sharedList('Eins'), await sharedList('Zwei')];
        const foreign = await addGroup(c.owner, two.base, 'Fremd');
        assert.equal((await c.owner.patch(`${one.base}/items/${one.item.id}`, { groupId: foreign.id })).body.item.groupId, null);
        assert.equal((await c.owner.patch(`${one.base}/groups/${foreign.id}`, { name: 'x' })).status, 404);
        await c.owner.delete(`${one.base}/groups/${foreign.id}`);
        assert.deepEqual(groupNames((await c.owner.get(two.base)).body.list), ['Fremd']);
        assert.equal((await c.owner.delete(two.base)).status, 204, 'a list with groups can be deleted');
    });

    test('an item for a group deleted in the meantime is not lost', async () => {
        const { base } = await sharedList();
        const res = await c.owner.post(`${base}/items`, { id: randomUUID(), name: 'Später', groupId: randomUUID(), position: 1 });
        assert.deepEqual([res.status, res.body.item.groupId], [201, null]);
    });

    test('invalid input and limits', async () => {
        const { base, item } = await sharedList();
        for (const name of ['', ' ', 'x'.repeat(61), null, 5]) assert.equal((await c.owner.post(`${base}/groups`, { name })).status, 400);
        for (const body of [{ position: '1' }, { position: null }, { position: 1e16 }, { groupId: 'x' }, { groupId: 5 }]) {
            assert.equal((await c.owner.patch(`${base}/items/${item.id}`, body)).status, 400, JSON.stringify(body));
        }
        for (const ids of [undefined, 'x', ['x'], Array.from({ length: 51 }, randomUUID)]) {
            assert.equal((await c.owner.request('PUT', `${base}/groups/order`, { ids })).status, 400);
        }
        for (let i = 0; i < 50; i++) assert.equal((await c.owner.post(`${base}/groups`, { name: 'x' })).status, 201);
        assert.equal((await c.owner.post(`${base}/groups`, { name: 'x' })).body.error.code, 'LIMIT_REACHED');
    });
});

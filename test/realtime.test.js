'use strict';

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { resetDatabase, startApp, randomUUID } = require('./helper');

let app;
let anna;
let ben;
before(async () => {
    await resetDatabase();
    app = await startApp();
    anna = app.client();
    ben = app.client();
    await anna.register('anna');
    await ben.register('ben');
});
after(() => app.stop());

async function shared() {
    const list = await anna.createList('Gemeinsam');
    const { members } = (await anna.post(`/api/lists/${list.id}/members`, { username: 'ben', role: 'write' })).body;
    return { list, base: `/api/lists/${list.id}`, benId: members[0].id };
}

describe('simultaneous changes', () => {
    test('parallel writes by several users are all kept', async () => {
        const { base } = await shared();
        const before2 = (await anna.get(base)).body.list.version;
        await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? anna : ben).addItem(base, `Eintrag ${i}`)));
        const { items, version } = (await anna.get(base)).body.list;
        assert.equal(new Set(items.map((i) => i.name)).size, 40);
        assert.equal(version, before2 + 40, 'every change has its own version');
        await Promise.all(items.map((item, i) => (i % 2 ? anna : ben).patch(`${base}/items/${item.id}`, { done: true })));
        assert.ok((await anna.get(base)).body.list.items.every((i) => i.done));
    });

    test('edits to different fields are merged', async () => {
        const { base } = await shared();
        const item = await anna.addItem(base, 'Milch', '1 l');
        const url = `${base}/items/${item.id}`;
        const results = await Promise.all([
            anna.patch(url, { name: 'Hafermilch', expected: { name: 'Milch' } }),
            ben.patch(url, { quantity: '2 l', expected: { quantity: '1 l' } }),
            ben.patch(url, { done: true }),
        ]);
        assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
        const [now] = (await anna.get(base)).body.list.items;
        assert.deepEqual([now.name, now.quantity, now.done], ['Hafermilch', '2 l', true]);
    });

    test('edits to the same field are reported as conflict instead of being overwritten', async () => {
        const { base } = await shared();
        const item = await anna.addItem(base, 'Käse');
        const url = `${base}/items/${item.id}`;
        const results = await Promise.all([
            anna.patch(url, { name: 'Gouda', expected: { name: 'Käse' } }),
            ben.patch(url, { name: 'Feta', expected: { name: 'Käse' } }),
        ]);
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
        const lost = results.find((r) => r.status === 409);
        const won = results.find((r) => r.status === 200);
        assert.equal(lost.body.error.code, 'ITEM_CONFLICT');
        assert.equal(lost.body.error.item.name, won.body.item.name, 'the conflict contains the current state');
        // Same value from both sides is not a conflict, neither is a repeated request
        assert.equal((await ben.patch(url, { name: won.body.item.name, expected: { name: 'Käse' } })).status, 200);
    });

    test('editing a deleted item is reported', async () => {
        const { base } = await shared();
        const item = await anna.addItem(base, 'Weg');
        await ben.delete(`${base}/items/${item.id}`);
        assert.equal((await anna.patch(`${base}/items/${item.id}`, { name: 'x' })).body.error.code, 'ITEM_NOT_FOUND');
    });

    test('nothing can be written after access has been revoked', async () => {
        for (let i = 0; i < 5; i++) {
            const { base, list, benId } = await shared();
            const writes = Array.from({ length: 6 }, () => ben.post(`${base}/items`, { id: randomUUID(), name: 'x' }));
            const revoke = anna.delete(`${base}/members/${benId}`).then(async () => (await anna.get(base)).body.list.items.length);
            const atRevocation = await revoke;
            const results = await Promise.all(writes);
            assert.ok(results.every((r) => [201, 404].includes(r.status)));
            const [[{ n }]] = await app.pool.execute('SELECT COUNT(*) AS n FROM list_items WHERE list_id = ?', [list.id]);
            assert.equal(n, atRevocation);
        }
    });
});

describe('live updates', () => {
    test('changes reach other members without content being pushed', async () => {
        const { list, base } = await shared();
        const stream = await ben.events();
        await anna.addItem(base, 'Geheimzutat');
        const { data } = await stream.list(list.id);
        assert.equal(data.version, (await ben.get(base)).body.list.version);
        assert.ok(!JSON.stringify(stream.events).includes('Geheimzutat'));
        stream.close();
    });

    test('strangers receive nothing', async () => {
        const stranger = app.client();
        await stranger.register('stranger');
        const { list, base } = await shared();
        const [own, foreign] = [await ben.events(), await stranger.events()];
        await anna.addItem(base, 'x');
        await own.list(list.id);
        assert.equal(foreign.events.filter((e) => e.event === 'list').length, 0);
        own.close();
        foreign.close();
    });

    test('a new display name reaches own devices and members, but not strangers', async () => {
        await shared();
        const stranger = app.client();
        await stranger.register('nosy');
        const [device, member, foreign] = [await anna.events(), await ben.events(), await stranger.events()];
        await anna.patch('/api/auth/profile', { displayName: 'Anna B.' });
        const has = (stream) => stream.events.some((e) => e.event === 'names');
        for (let i = 0; i < 60 && !(has(device) && has(member)); i++) await new Promise((r) => { setTimeout(r, 50); });
        assert.deepEqual([has(device), has(member), has(foreign)], [true, true, false]);
        assert.ok(!JSON.stringify(member.events).includes('Anna B.'), 'content is not pushed');
        for (const stream of [device, member, foreign]) stream.close();
    });

    test('a new display name of a member reaches everybody who sees what they checked off', async () => {
        const { base } = await shared();
        const cleo = app.client();
        await cleo.register('cleo');
        await anna.post(`${base}/members`, { username: 'cleo', role: 'read' });
        const item = await anna.addItem(base, 'x');
        const rename = async (displayName) => {
            const streams = [await anna.events(), await cleo.events()];
            await ben.patch('/api/auth/profile', { displayName });
            const has = (stream) => stream.events.some((e) => e.event === 'names');
            for (let i = 0; i < 10 && !streams.every(has); i++) await new Promise((r) => { setTimeout(r, 50); });
            for (const stream of streams) stream.close();
            return streams.map(has);
        };
        assert.equal((await rename('Benni'))[1], false, 'cleo does not see the name yet');
        await ben.patch(`${base}/items/${item.id}`, { done: true });
        assert.deepEqual(await rename('ben'), [true, true]);
        await ben.patch(`${base}/items/${item.id}`, { done: false });
        assert.deepEqual(await rename('Benni'), [true, true], 'also for resetting');
        await ben.patch('/api/auth/profile', { displayName: 'ben' });
    });

    test('invited and removed members are informed', async () => {
        const list = await anna.createList('Neu');
        const stream = await ben.events();
        const { members } = (await anna.post(`/api/lists/${list.id}/members`, { username: 'ben', role: 'read' })).body;
        await stream.list(list.id);
        const seen = stream.events.length;
        await anna.delete(`/api/lists/${list.id}/members/${members[0].id}`);
        await stream.list(list.id, seen);
        const seen2 = stream.events.length;
        await anna.addItem(`/api/lists/${list.id}`, 'x');
        await new Promise((r) => { setTimeout(r, 150); });
        assert.equal(stream.events.length, seen2, 'no more events after removal');
        stream.close();
    });

    test('guests with a share link are updated until the link is revoked', async () => {
        const list = await anna.createList('Offen', 'public');
        const guest = app.client();
        const stream = await guest.events(`?share=${list.shareToken}`);
        assert.equal(stream.status, 200);
        await anna.addItem(`/api/lists/${list.id}`, 'x');
        await stream.list(list.id);
        await anna.post(`/api/lists/${list.id}/share-link`);
        await stream.closed();
        assert.equal((await guest.get(`/api/events?share=${list.shareToken}`)).status, 404);
        assert.equal((await guest.get('/api/events')).status, 401);
    });

    test('deleting a list informs everyone', async () => {
        const { list, base } = await shared();
        const stream = await ben.events();
        await anna.delete(base);
        assert.equal((await stream.list(list.id)).data.version, null);
        stream.close();
    });

    test('logging out closes the stream of that session', async () => {
        const c = app.client();
        await c.register('leaver');
        const stream = await c.events();
        await c.post('/api/auth/logout');
        await stream.closed();
    });
});

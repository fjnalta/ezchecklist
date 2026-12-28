'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let ops;
before(async () => { ops = await import('../public/js/ops.js'); });

const milk = { id: 'm', name: 'Milch', quantity: '1 l', done: false };

test('pending operations are shown on top of the server state', () => {
    const items = [milk, { id: 'b', name: 'Brot', quantity: null, done: false }];
    const result = ops.applyOps(items, [
        { type: 'create', itemId: 'e', changes: { name: 'Eier' } },
        { type: 'update', itemId: 'e', changes: { done: true } },
        { type: 'update', itemId: 'm', changes: { quantity: '2 l' } },
        { type: 'delete', itemId: 'b' },
        { type: 'update', itemId: 'm', changes: { name: 'failed' }, status: 'failed' },
        { type: 'update', itemId: 'unknown', changes: { name: 'x' } },
    ]);
    assert.deepEqual(result.map((i) => [i.name, i.quantity, i.done, Boolean(i.pending)]), [['Milch', '2 l', false, true], ['Eier', null, true, true]]);
    assert.equal(items[0].quantity, '1 l', 'server state is untouched');
});

test('an item created twice (answer lost, already in the server state) shows up once', () => {
    assert.equal(ops.applyOps([milk], [{ type: 'create', itemId: 'm', changes: { name: 'Milch' } }]).length, 1);
});

test('only changed fields are sent, together with the expected values', () => {
    assert.equal(ops.diffItem(milk, { name: 'Milch', quantity: '1 l' }), null);
    assert.deepEqual(ops.diffItem(milk, { name: 'Milch', quantity: null }), { changes: { quantity: null }, expected: { quantity: '1 l' } });
});

test('requests go to the member or share link address', () => {
    assert.equal(ops.toRequest({ type: 'delete', listId: 'L', itemId: 'm' }).path, '/api/lists/L/items/m');
    assert.equal(ops.toRequest({ type: 'create', token: 'T', itemId: 'm', changes: { name: 'x' } }).path, '/api/shared/T/items');
});

test('errors never lose a change silently', () => {
    const edit = { type: 'update', changes: { name: 'x' } };
    const check = { type: 'update', changes: { done: true } };
    for (const status of [undefined, 408, 429, 502, 503, 504]) assert.equal(ops.classifyError(edit, { status }), 'retry');
    assert.equal(ops.classifyError(edit, { status: 401 }), 'login');
    for (const status of [400, 403, 404, 409]) assert.equal(ops.classifyError(edit, { status }), 'failed');
    assert.equal(ops.classifyError(edit, { status: 404, code: 'ITEM_NOT_FOUND' }), 'failed');
    assert.equal(ops.classifyError(check, { status: 404, code: 'ITEM_NOT_FOUND' }), 'drop');
    assert.equal(ops.classifyError(edit, { status: 500 }), 'retry');
    assert.equal(ops.classifyError({ ...edit, attempts: 4 }, { status: 500 }), 'failed', 'a permanent error must not block the queue');
});

test('changes to an item that could not be created are folded together', () => {
    const create = { seq: 1, type: 'create', itemId: 'e', changes: { name: 'Eier', quantity: null } };
    const later = [create, { seq: 2, type: 'update', itemId: 'e', changes: { quantity: '6' } }, { seq: 3, type: 'update', itemId: 'm', changes: {} }];
    assert.deepEqual(ops.foldIntoCreate(create, later), { changes: { name: 'Eier', quantity: '6' }, deleted: false, remove: [2] });
    assert.equal(ops.foldIntoCreate(create, [...later, { seq: 4, type: 'delete', itemId: 'e' }]).deleted, true);
});

'use strict';

const { test, before, describe } = require('node:test');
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

test('checking off shows the own name right away, other changes keep the name', () => {
    const items = [milk, { id: 'b', name: 'Brot', quantity: null, done: true, doneBy: 'Ben' }];
    const update = (itemId, changes) => ({ type: 'update', itemId, changes });
    const run = (list, me) => ops.applyOps(items, list, me).map((i) => i.doneBy ?? null);
    assert.deepEqual(run([update('m', { done: true })], 'Anna'), ['Anna', 'Ben']);
    assert.deepEqual(run([update('m', { done: true })]), [null, 'Ben'], 'guests have no name');
    assert.deepEqual(run([update('b', { done: true }), update('b', { quantity: '2' })], 'Anna'), [null, 'Ben']);
    assert.deepEqual(run([update('b', { done: false })], 'Anna'), [null, null]);
    assert.deepEqual(run([update('b', { done: false }), update('b', { done: true })], 'Anna'), [null, 'Anna']);
});

test('checking off counts from the moment it happened, not from when it is sent', () => {
    const op = { type: 'update', listId: 'L', itemId: 'm', changes: { done: true }, createdAt: Date.UTC(2026, 11, 29, 17, 5) };
    const doneAt = '2026-12-29T17:05:00.000Z';
    const shown = ({ done, doneBy, doneByGuest, doneAt: at }) => [done, doneBy, doneByGuest, at];
    assert.deepEqual(shown(ops.applyOps([milk], [op], 'Anna')[0]), [true, 'Anna', false, doneAt]);
    assert.deepEqual(shown(ops.applyOps([milk], [op])[0]), [true, null, true, doneAt]);
    assert.deepEqual(shown(ops.applyOps([milk], [op, { ...op, changes: { done: false } }])[0]), [false, null, false, null]);
    assert.deepEqual(ops.toRequest(op).body, { done: true, doneAt });
    const open = { ...op, changes: { done: false } };
    assert.deepEqual(ops.toRequest(open).body, { done: false, resetAt: doneAt });
    assert.deepEqual(ops.toRequest({ ...op, changes: { quantity: '2' } }).body, { quantity: '2' });
    const reset = (list, me) => ops.applyOps([milk], list, me).map((i) => [i.resetBy, i.resetByGuest, i.resetAt])[0];
    assert.deepEqual(reset([op, open], 'Anna'), ['Anna', false, doneAt]);
    assert.deepEqual(reset([op, open]), [null, true, doneAt]);
    assert.deepEqual(reset([op, open, op], 'Anna'), [null, false, null]);
});

describe('moving items', () => {
    const item = (id, position, extra = {}) => ({ id, position, groupId: null, done: false, ...extra });
    const list = [item('a', 1), item('b', 2), item('x', 2.5, { done: true }), item('c', 3), item('g', 7, { groupId: 'G' })];
    /** Applies a move like the app does and returns the resulting order of the group */
    const run = (items, id, groupId, beforeId) => {
        const changes = ops.moveItem(items, id, groupId, beforeId);
        const next = ops.applyOps(items, changes.map(({ item: i, changes: c }) => ({ type: 'update', itemId: i.id, changes: c })));
        return { count: changes.length, next, order: next.filter((i) => i.groupId === groupId).map((i) => i.id).join('') };
    };

    test('one change is enough to put an item anywhere', () => {
        assert.deepEqual([run(list, 'c', null, 'a').order, run(list, 'c', null, 'a').count], ['cabx', 1]);
        assert.equal(run(list, 'c', null, 'b').order, 'acbx');
        assert.equal(run(list, 'a', null, null).order, 'bxca');
        assert.equal(run(list, 'a', 'G', 'g').order, 'ag');
        assert.equal(run(list, 'a', 'G', null).order, 'ga');
        assert.equal(run(list, 'a', 'empty', null).order, 'a');
        assert.equal(run(list, 'a', null, 'deleted').order, 'bxca', 'the neighbour is gone: to the end');
    });

    test('nothing happens if the item is already there', () => {
        for (const [id, before] of [['a', 'b'], ['b', 'c'], ['c', null], ['b', 'b']]) assert.deepEqual(ops.moveItem(list, id, null, before), [], id);
        assert.deepEqual(ops.moveItem(list, 'gone', null, 'a'), []);
    });

    test('still works when there is no number left between two neighbours', () => {
        let items = [item('a', 1), item('b', 1), item('c', 1)];
        assert.equal(run(items, 'c', null, 'b').order, 'acb', 'equal positions');
        items = [item('a', 1), item('b', 2), item('c', 3)];
        for (let i = 0; i < 300; i++) {
            const [, second, third] = items;
            const { next, order } = run(items, third.id, null, second.id);
            assert.equal(order, `${items[0].id}${third.id}${second.id}`, `round ${i}`);
            items = next;
        }
    });

    test('new items go to the end of their group, lists from an older version leave it to the server', () => {
        assert.equal(ops.endPosition(list, null), 4);
        assert.equal(ops.endPosition(list, 'G'), 8);
        assert.equal(ops.endPosition(list, 'empty'), 1);
        assert.equal(ops.endPosition([milk], null), undefined);
        assert.deepEqual(ops.moveItem([milk, { ...milk, id: 'n' }], 'n', null, 'm'), []);
    });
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

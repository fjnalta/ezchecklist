/**
 * Pure functions for pending item changes ("operations").
 *
 * What the user sees is always: last known server state + own operations that
 * have not been confirmed yet. Reloading the server state can therefore never
 * swallow a local change.
 */

/** Applies operations to the items of a list. */
export function applyOps(items, ops) {
    let result = items.map((item) => ({ ...item }));
    for (const op of ops) {
        if (op.status === 'failed') continue;
        const index = result.findIndex((item) => item.id === op.itemId);
        if (op.type === 'create') {
            if (index < 0) result.push({ id: op.itemId, done: false, quantity: null, ...op.changes, pending: true });
        } else if (op.type === 'update') {
            if (index >= 0) result[index] = { ...result[index], ...op.changes, pending: true };
        } else if (op.type === 'delete' && index >= 0) {
            result = result.filter((_, i) => i !== index);
        }
    }
    return result;
}

/** Applies the server's answer to a confirmed operation to the known server state. */
export function confirmOp(items, op, item) {
    if (op.type === 'delete') return items.filter((i) => i.id !== op.itemId);
    const index = items.findIndex((i) => i.id === item.id);
    return index < 0 ? [...items, item] : items.map((i) => (i.id === item.id ? item : i));
}

/** Request for an operation */
export function toRequest(op) {
    const base = op.token ? `/api/shared/${op.token}` : `/api/lists/${op.listId}`;
    if (op.type === 'create') return { method: 'POST', path: `${base}/items`, body: { id: op.itemId, ...op.changes } };
    const path = `${base}/items/${op.itemId}`;
    if (op.type === 'delete') return { method: 'DELETE', path };
    return { method: 'PATCH', path, body: { ...op.changes, ...(op.expected ? { expected: op.expected } : {}) } };
}

/**
 * Decides what happens to an operation after an error:
 *  'retry'  temporary problem, keep it and try again later
 *  'login'  session expired, keep it until the user has signed in again
 *  'drop'   pointless by now, nothing is lost
 *  'failed' the user has to decide
 */
export function classifyError(op, err) {
    if (!err.status || err.status === 429 || err.status === 408 || (err.status > 500 && err.status < 600)) return 'retry';
    if (err.status === 401) return 'login';
    if (err.status === 500) return (op.attempts ?? 0) >= 4 ? 'failed' : 'retry';
    if (err.code === 'ITEM_NOT_FOUND' && op.changes?.name === undefined && op.changes?.quantity === undefined) return 'drop';
    return 'failed';
}

/** If creating an item failed for good, later changes to it are folded into that one operation. */
export function foldIntoCreate(create, later) {
    const related = later.filter((op) => op.itemId === create.itemId && op.seq > create.seq);
    let changes = { ...create.changes };
    let deleted = false;
    for (const op of related) {
        if (op.type === 'delete') deleted = true;
        else changes = { ...changes, ...op.changes };
    }
    return { changes, deleted, remove: related.map((op) => op.seq) };
}

/** Only the fields that differ, together with the values the user was looking at */
export function diffItem(before, after) {
    const changes = {};
    const expected = {};
    for (const field of ['name', 'quantity']) {
        if (after[field] !== before[field]) {
            changes[field] = after[field];
            expected[field] = before[field];
        }
    }
    return Object.keys(changes).length ? { changes, expected } : null;
}

export const progress = (items) => ({ total: items.length, done: items.filter((i) => i.done).length });

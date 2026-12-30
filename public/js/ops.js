/**
 * Pure functions for pending item changes ("operations").
 *
 * What the user sees is always: last known server state + own operations that
 * have not been confirmed yet. Reloading the server state can therefore never
 * swallow a local change.
 */

/** Applies operations to the items of a list. me is the display name of the user, null for guests. */
export function applyOps(items, ops, me = null) {
    let result = items.map((item) => ({ ...item }));
    for (const op of ops) {
        if (op.status === 'failed') continue;
        const index = result.findIndex((item) => item.id === op.itemId);
        if (op.type === 'create') {
            if (index < 0) result.push({ id: op.itemId, done: false, quantity: null, ...op.changes, pending: true });
        } else if (op.type === 'update') {
            if (index < 0) continue;
            const before = result[index];
            const next = { ...before, ...op.changes, pending: true };
            // Same rule as on the server: only a real change of the check mark counts.
            if (next.done !== before.done) Object.assign(next, toggled(next.done, me, timeOf(op)));
            result[index] = next;
        } else if (op.type === 'delete' && index >= 0) {
            result = result.filter((_, i) => i !== index);
        }
    }
    return sortItems(result);
}

/** Who checked an item off or reset it, and when. Only the last of both is known. */
function toggled(done, me, at) {
    const actor = { by: me, guest: me === null, at };
    const nobody = { by: null, guest: false, at: null };
    const [d, r] = done ? [actor, nobody] : [nobody, actor];
    return { doneBy: d.by, doneByGuest: d.guest, doneAt: d.at, resetBy: r.by, resetByGuest: r.guest, resetAt: r.at };
}

/** When the user made the change, no matter when it gets sent */
const timeOf = (op) => new Date(op.createdAt ?? Date.now()).toISOString();

/** Same order as on the server. New items without a position come last, equal positions keep their order. */
const sortItems = (items) => items.sort((a, b) => {
    const [x, y] = [a.position ?? Infinity, b.position ?? Infinity];
    return x < y ? -1 : x > y ? 1 : 0;
});

const inGroup = (items, groupId) => items.filter((i) => (i.groupId ?? null) === groupId);

/** Position at the end of a group. Undefined leaves the choice to the server (lists cached by an older version). */
export function endPosition(items, groupId) {
    const positions = inGroup(items, groupId).map((i) => i.position);
    if (positions.includes(undefined)) return undefined;
    return Math.max(0, ...positions) + 1;
}

/**
 * Moves an item in front of another one (beforeId null: to the end) and returns
 * the necessary changes as [{ item, changes }]. Usually that is a single one:
 * the item gets a number between its new neighbours. Only if there is no number
 * left between them the whole group is numbered again.
 */
export function moveItem(items, id, groupId, beforeId) {
    const moved = items.find((i) => i.id === id);
    if (!moved || items.some((i) => i.position === undefined)) return [];
    const group = inGroup(items, groupId);
    const sameGroup = group.includes(moved);
    if (sameGroup) {
        // Done items are shown elsewhere, so only the open ones count for "already there".
        const next = group.slice(group.indexOf(moved) + 1).find((i) => !i.done);
        if (id === beforeId || (next?.id ?? null) === beforeId) return [];
    }
    const rest = group.filter((i) => i !== moved);
    const found = rest.findIndex((i) => i.id === beforeId);
    const index = found < 0 ? rest.length : found;
    const low = rest[index - 1]?.position ?? -Infinity;
    const high = rest[index]?.position ?? Infinity;
    let position = (low + high) / 2;
    if (high === Infinity) position = low === -Infinity ? 1 : low + 1;
    else if (low === -Infinity) position = high - 1;

    const target = sameGroup ? {} : { groupId };
    if (low < position && position < high) return [{ item: moved, changes: { ...target, position } }];
    return [...rest.slice(0, index), moved, ...rest.slice(index)]
        .map((item, i) => ({ item, changes: { ...(item === moved ? target : {}), position: i + 1 } }))
        .filter(({ item, changes }) => item === moved || item.position !== changes.position);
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
    const time = op.changes.done === undefined ? {} : { [op.changes.done ? 'doneAt' : 'resetAt']: timeOf(op) };
    return { method: 'PATCH', path, body: { ...op.changes, ...time, ...(op.expected ? { expected: op.expected } : {}) } };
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

'use strict';

const { badRequest, conflict, notFound } = require('../errors');
const { writeList } = require('./write');

const MAX_ITEMS_PER_LIST = 1000;
const SELECT = `SELECT i.id, i.list_id AS listId, i.group_id AS groupId, i.position, i.name, i.quantity, i.done,
    i.done_by AS doneById, d.display_name AS doneByName, i.done_by_guest AS doneByGuest, i.done_at AS doneAt,
    i.reset_by AS resetById, r.display_name AS resetByName, i.reset_by_guest AS resetByGuest, i.reset_at AS resetAt,
    i.created_at AS createdAt, i.updated_at AS updatedAt
    FROM list_items i LEFT JOIN users d ON d.id = i.done_by LEFT JOIN users r ON r.id = i.reset_by`;

/** doneBy and resetBy are missing for share links: names are not shown to anonymous holders of a link. */
const present = (row, ref) => ({
    id: row.id,
    groupId: row.groupId,
    position: row.position,
    name: row.name,
    quantity: row.quantity,
    done: Boolean(row.done),
    ...(ref.token === undefined && { doneBy: row.doneByName, resetBy: row.resetByName }),
    doneByGuest: Boolean(row.doneByGuest),
    doneAt: row.doneAt,
    resetByGuest: Boolean(row.resetByGuest),
    resetAt: row.resetAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
});

async function itemsOf(conn, listId, ref) {
    const [rows] = await conn.execute(`${SELECT} WHERE i.list_id = ? ORDER BY i.position, i.created_at, i.id`, [listId]);
    return rows.map((row) => present(row, ref));
}

/** A group that has been deleted in the meantime is no reason to refuse an item, it ends up without a group. */
async function knownGroup(conn, listId, groupId) {
    if (!groupId) return null;
    const [rows] = await conn.execute('SELECT id FROM list_groups WHERE id = ? AND list_id = ?', [groupId, listId]);
    return rows.length ? groupId : null;
}

async function endOfGroup(conn, listId, groupId) {
    const [[{ last }]] = await conn.execute('SELECT MAX(position) AS last FROM list_items WHERE list_id = ? AND group_id <=> ?', [listId, groupId]);
    return (last ?? 0) + 1;
}

/**
 * All writes are repeatable: if a response gets lost, the client may send the
 * same change again without anything happening twice.
 */
class ItemService {
    constructor(pool, hub) {
        this.pool = pool;
        this.hub = hub;
    }

    /**
     * Without a position the item goes to the end of its group. An item that is
     * done from the start was restored after deleting it. Neither person nor time
     * is recorded for it, because it was not checked off just now and not
     * necessarily by whoever restores it.
     */
    async create(ref, { id, name, quantity, done, groupId, position }) {
        const result = await writeList(this.pool, this.hub, ref, async (conn, list) => {
            const existing = await this.find(conn, id);
            if (existing) {
                if (existing.listId !== list.id) throw conflict('ID_TAKEN', 'Dieser Eintrag existiert bereits.');
                return { item: present(existing, ref), created: false, unchanged: true };
            }
            const [[{ n }]] = await conn.execute('SELECT COUNT(*) AS n FROM list_items WHERE list_id = ?', [list.id]);
            if (n >= MAX_ITEMS_PER_LIST) {
                throw badRequest('LIMIT_REACHED', `Eine Liste kann höchstens ${MAX_ITEMS_PER_LIST} Einträge enthalten.`);
            }
            const group = await knownGroup(conn, list.id, groupId);
            await conn.execute(
                `INSERT INTO list_items (id, list_id, group_id, position, name, quantity, done, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
                [id, list.id, group, position ?? await endOfGroup(conn, list.id, group), name, quantity, done ? 1 : 0],
            );
            return { item: present(await this.find(conn, id), ref), created: true };
        });
        return { item: result.item, created: result.created, version: result.version };
    }

    /**
     * changes only holds modified fields, so edits to different fields of the
     * same item are merged. expected holds the values the user was looking at
     * while editing. If someone else changed the same field in the meantime,
     * nothing is overwritten and a conflict is reported instead. For checking
     * off and moving the last change simply wins. toggledAt is the time at
     * which the item was checked off or reset on the device, which may have been
     * offline.
     */
    async update(ref, itemId, changes, { expected = {}, toggledAt = new Date() } = {}) {
        const { item, version } = await writeList(this.pool, this.hub, ref, async (conn, list) => {
            const current = await this.find(conn, itemId);
            if (!current || current.listId !== list.id) throw itemNotFound();

            for (const field of ['name', 'quantity']) {
                if (changes[field] === undefined || expected[field] === undefined) continue;
                if (current[field] !== expected[field] && current[field] !== changes[field]) {
                    throw conflict('ITEM_CONFLICT', 'Jemand anderes hat diesen Eintrag inzwischen geändert.', { item: present(current, ref) });
                }
            }
            const groupId = changes.groupId === undefined ? current.groupId : await knownGroup(conn, list.id, changes.groupId);
            const next = {
                groupId,
                position: changes.position ?? (groupId === current.groupId ? current.position : await endOfGroup(conn, list.id, groupId)),
                name: changes.name ?? current.name,
                quantity: changes.quantity === undefined ? current.quantity : changes.quantity,
                done: changes.done ?? Boolean(current.done),
            };
            const before = { ...current, done: Boolean(current.done) };
            if (Object.keys(next).every((field) => next[field] === before[field])) {
                return { item: present(current, ref), unchanged: true };
            }
            // Only whoever really checks the item off or resets it counts, not somebody who edits or moves it later.
            let doneBy = [current.doneById, current.doneByGuest, current.doneAt];
            let resetBy = [current.resetById, current.resetByGuest, current.resetAt];
            if (next.done !== before.done) {
                const nobody = [null, 0, null];
                const actor = [ref.userId ?? null, ref.token === undefined ? 0 : 1, toggledAt];
                [doneBy, resetBy] = next.done ? [actor, nobody] : [nobody, actor];
            }
            await conn.execute(
                `UPDATE list_items SET group_id = ?, position = ?, name = ?, quantity = ?, done = ?,
                        done_by = ?, done_by_guest = ?, done_at = ?,
                        reset_by = ?, reset_by_guest = ?, reset_at = ?, updated_at = UTC_TIMESTAMP(6) WHERE id = ?`,
                [next.groupId, next.position, next.name, next.quantity, next.done ? 1 : 0, ...doneBy, ...resetBy, itemId],
            );
            return { item: present(await this.find(conn, itemId), ref) };
        });
        return { item, version };
    }

    async remove(ref, itemId) {
        const { version } = await writeList(this.pool, this.hub, ref, async (conn, list) => {
            const [result] = await conn.execute('DELETE FROM list_items WHERE id = ? AND list_id = ?', [itemId, list.id]);
            return { unchanged: result.affectedRows === 0 };
        });
        return { version };
    }

    async find(conn, id) {
        const [rows] = await conn.execute(`${SELECT} WHERE i.id = ?`, [id]);
        return rows[0];
    }
}

const itemNotFound = () => notFound('ITEM_NOT_FOUND', 'Dieser Eintrag wurde inzwischen gelöscht.');

module.exports = { ItemService, itemsOf };

'use strict';

const { badRequest, conflict, notFound } = require('../errors');
const { writeList } = require('./write');

const MAX_ITEMS_PER_LIST = 1000;
const COLUMNS = 'id, list_id AS listId, group_id AS groupId, position, name, quantity, done, created_at AS createdAt, updated_at AS updatedAt';

const present = (row) => ({
    id: row.id,
    groupId: row.groupId,
    position: row.position,
    name: row.name,
    quantity: row.quantity,
    done: Boolean(row.done),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
});

async function itemsOf(conn, listId) {
    const [rows] = await conn.execute(`SELECT ${COLUMNS} FROM list_items WHERE list_id = ? ORDER BY position, created_at, id`, [listId]);
    return rows.map(present);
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

    /** Without a position the item goes to the end of its group. */
    async create(ref, { id, name, quantity, done, groupId, position }) {
        const result = await writeList(this.pool, this.hub, ref, async (conn, list) => {
            const existing = await this.find(conn, id);
            if (existing) {
                if (existing.listId !== list.id) throw conflict('ID_TAKEN', 'Dieser Eintrag existiert bereits.');
                return { item: present(existing), created: false, unchanged: true };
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
            return { item: present(await this.find(conn, id)), created: true };
        });
        return { item: result.item, created: result.created, version: result.version };
    }

    /**
     * changes only holds modified fields, so edits to different fields of the
     * same item are merged. expected holds the values the user was looking at
     * while editing. If someone else changed the same field in the meantime,
     * nothing is overwritten and a conflict is reported instead. For checking
     * off and moving the last change simply wins.
     */
    async update(ref, itemId, changes, expected = {}) {
        const { item, version } = await writeList(this.pool, this.hub, ref, async (conn, list) => {
            const current = await this.find(conn, itemId);
            if (!current || current.listId !== list.id) throw itemNotFound();

            for (const field of ['name', 'quantity']) {
                if (changes[field] === undefined || expected[field] === undefined) continue;
                if (current[field] !== expected[field] && current[field] !== changes[field]) {
                    throw conflict('ITEM_CONFLICT', 'Jemand anderes hat diesen Eintrag inzwischen geändert.', { item: present(current) });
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
                return { item: present(current), unchanged: true };
            }
            await conn.execute(
                'UPDATE list_items SET group_id = ?, position = ?, name = ?, quantity = ?, done = ?, updated_at = UTC_TIMESTAMP(6) WHERE id = ?',
                [next.groupId, next.position, next.name, next.quantity, next.done ? 1 : 0, itemId],
            );
            return { item: present(await this.find(conn, itemId)) };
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
        const [rows] = await conn.execute(`SELECT ${COLUMNS} FROM list_items WHERE id = ?`, [id]);
        return rows[0];
    }
}

const itemNotFound = () => notFound('ITEM_NOT_FOUND', 'Dieser Eintrag wurde inzwischen gelöscht.');

module.exports = { ItemService, itemsOf };

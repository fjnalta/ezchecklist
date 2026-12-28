'use strict';

const { withTransaction } = require('../db');
const { badRequest, conflict, notFound } = require('../errors');
const { requireList } = require('./access');

const MAX_ITEMS_PER_LIST = 1000;
const COLUMNS = 'id, list_id AS listId, name, quantity, done, created_at AS createdAt, updated_at AS updatedAt';

const present = (row) => ({
    id: row.id,
    name: row.name,
    quantity: row.quantity,
    done: Boolean(row.done),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
});

async function itemsOf(conn, listId) {
    const [rows] = await conn.execute(`SELECT ${COLUMNS} FROM list_items WHERE list_id = ? ORDER BY created_at, id`, [listId]);
    return rows.map(present);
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

    async create(ref, { id, name, quantity, done }) {
        const result = await this.write(ref, async (conn, list) => {
            const existing = await this.find(conn, id);
            if (existing) {
                if (existing.listId !== list.id) throw conflict('ID_TAKEN', 'Dieser Eintrag existiert bereits.');
                return { item: present(existing), created: false, unchanged: true };
            }
            const [[{ n }]] = await conn.execute('SELECT COUNT(*) AS n FROM list_items WHERE list_id = ?', [list.id]);
            if (n >= MAX_ITEMS_PER_LIST) {
                throw badRequest('LIMIT_REACHED', `Eine Liste kann höchstens ${MAX_ITEMS_PER_LIST} Einträge enthalten.`);
            }
            await conn.execute(
                `INSERT INTO list_items (id, list_id, name, quantity, done, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
                [id, list.id, name, quantity, done ? 1 : 0],
            );
            return { item: present(await this.find(conn, id)), created: true };
        });
        return { item: result.item, created: result.created, version: result.version };
    }

    /**
     * changes only holds modified fields, so edits to different fields of the
     * same item are merged. expected holds the values the user was looking at
     * while editing. If someone else changed the same field in the meantime,
     * nothing is overwritten and a conflict is reported instead.
     */
    async update(ref, itemId, changes, expected = {}) {
        const { item, version } = await this.write(ref, async (conn, list) => {
            const current = await this.find(conn, itemId);
            if (!current || current.listId !== list.id) throw itemNotFound();

            for (const field of ['name', 'quantity']) {
                if (changes[field] === undefined || expected[field] === undefined) continue;
                if (current[field] !== expected[field] && current[field] !== changes[field]) {
                    throw conflict('ITEM_CONFLICT', 'Jemand anderes hat diesen Eintrag inzwischen geändert.', { item: present(current) });
                }
            }
            const next = {
                name: changes.name ?? current.name,
                quantity: changes.quantity === undefined ? current.quantity : changes.quantity,
                done: changes.done ?? Boolean(current.done),
            };
            if (next.name === current.name && next.quantity === current.quantity && next.done === Boolean(current.done)) {
                return { item: present(current), unchanged: true };
            }
            await conn.execute(
                'UPDATE list_items SET name = ?, quantity = ?, done = ?, updated_at = UTC_TIMESTAMP(6) WHERE id = ?',
                [next.name, next.quantity, next.done ? 1 : 0, itemId],
            );
            return { item: present(await this.find(conn, itemId)) };
        });
        return { item, version };
    }

    async remove(ref, itemId) {
        const { version } = await this.write(ref, async (conn, list) => {
            const [result] = await conn.execute('DELETE FROM list_items WHERE id = ? AND list_id = ?', [itemId, list.id]);
            return { unchanged: result.affectedRows === 0 };
        });
        return { version };
    }

    async find(conn, id) {
        const [rows] = await conn.execute(`SELECT ${COLUMNS} FROM list_items WHERE id = ?`, [id]);
        return rows[0];
    }

    /** Frame for every write: check permission, lock, change, bump version, notify */
    async write(ref, fn) {
        const { listId, result } = await withTransaction(this.pool, async (conn) => {
            const { list } = await requireList(conn, ref, 'write', { lock: true });
            const r = await fn(conn, list);
            if (!r.unchanged) {
                await conn.execute('UPDATE lists SET version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [list.id]);
            }
            return { listId: list.id, result: { ...r, version: list.version + (r.unchanged ? 0 : 1) } };
        });
        if (!result.unchanged) await this.hub.listChanged(listId);
        return result;
    }
}

const itemNotFound = () => notFound('ITEM_NOT_FOUND', 'Dieser Eintrag wurde inzwischen gelöscht.');

module.exports = { ItemService, itemsOf };

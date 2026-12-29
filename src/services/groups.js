'use strict';

const crypto = require('node:crypto');
const { badRequest, notFound } = require('../errors');
const { writeList } = require('./write');

const MAX_GROUPS_PER_LIST = 50;

async function groupsOf(conn, listId) {
    const [rows] = await conn.execute('SELECT id, name FROM list_groups WHERE list_id = ? ORDER BY position, id', [listId]);
    return rows;
}

/** Groups of a list. Everybody who may edit the items may also structure them. */
class GroupService {
    constructor(pool, hub) {
        this.pool = pool;
        this.hub = hub;
    }

    async create(ref, name) {
        await writeList(this.pool, this.hub, ref, async (conn, list) => {
            const [[{ n, last }]] = await conn.execute('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS last FROM list_groups WHERE list_id = ?', [list.id]);
            if (n >= MAX_GROUPS_PER_LIST) {
                throw badRequest('LIMIT_REACHED', `Eine Liste kann höchstens ${MAX_GROUPS_PER_LIST} Gruppen enthalten.`);
            }
            await conn.execute('INSERT INTO list_groups (id, list_id, name, position) VALUES (?, ?, ?, ?)', [crypto.randomUUID(), list.id, name, last + 1]);
        });
    }

    async rename(ref, groupId, name) {
        await writeList(this.pool, this.hub, ref, async (conn, list) => {
            const [[group]] = await conn.execute('SELECT name FROM list_groups WHERE id = ? AND list_id = ?', [groupId, list.id]);
            if (!group) throw notFound('GROUP_NOT_FOUND', 'Diese Gruppe wurde inzwischen gelöscht.');
            if (group.name === name) return { unchanged: true };
            await conn.execute('UPDATE list_groups SET name = ? WHERE id = ?', [name, groupId]);
        });
    }

    /** The items stay on the list, without a group. */
    async remove(ref, groupId) {
        await writeList(this.pool, this.hub, ref, async (conn, list) => {
            const [result] = await conn.execute('DELETE FROM list_groups WHERE id = ? AND list_id = ?', [groupId, list.id]);
            return { unchanged: result.affectedRows === 0 };
        });
    }

    /** Groups that somebody else created or deleted in the meantime do no harm: they stay at the end or are ignored. */
    async reorder(ref, ids) {
        await writeList(this.pool, this.hub, ref, async (conn, list) => {
            const before = (await groupsOf(conn, list.id)).map((g) => g.id);
            const wanted = [...new Set(ids)].filter((id) => before.includes(id));
            const after = [...wanted, ...before.filter((id) => !wanted.includes(id))];
            if (after.join() === before.join()) return { unchanged: true };
            for (const [index, id] of after.entries()) {
                await conn.execute('UPDATE list_groups SET position = ? WHERE id = ?', [index + 1, id]);
            }
        });
    }
}

module.exports = { GroupService, groupsOf, MAX_GROUPS_PER_LIST };

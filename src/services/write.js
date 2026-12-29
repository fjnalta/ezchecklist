'use strict';

const { withTransaction } = require('../db');
const { requireList } = require('./access');

/**
 * Frame for every change to the contents of a list: check permission, lock,
 * change, bump version, notify. fn(conn, list) returns { unchanged: true } if
 * there was nothing to do.
 */
async function writeList(pool, hub, ref, fn) {
    const { listId, result } = await withTransaction(pool, async (conn) => {
        const { list } = await requireList(conn, ref, 'write', { lock: true });
        const r = await fn(conn, list) ?? {};
        if (!r.unchanged) {
            await conn.execute('UPDATE lists SET version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [list.id]);
        }
        return { listId: list.id, result: { ...r, version: list.version + (r.unchanged ? 0 : 1) } };
    });
    if (!result.unchanged) await hub.listChanged(listId);
    return result;
}

module.exports = { writeList };

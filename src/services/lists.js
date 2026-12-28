'use strict';

const crypto = require('node:crypto');
const { withTransaction } = require('../db');
const { badRequest, conflict, forbidden, notFound } = require('../errors');
const { requireList } = require('./access');
const { itemsOf } = require('./items');

const MAX_LISTS_PER_USER = 500;
const MAX_MEMBERS = 100;

// 256 bits of randomness, not guessable
const newToken = () => crypto.randomBytes(32).toString('base64url');

function present(list, role) {
    const result = {
        id: list.id,
        name: list.name,
        description: list.description,
        visibility: list.visibility,
        role,
        version: list.version,
        createdAt: list.createdAt,
        updatedAt: list.updatedAt,
    };
    if (role === 'owner') result.shareToken = list.shareToken;
    // Login names are not shown to anonymous holders of a share link.
    if (role !== 'link') result.owner = list.ownerName;
    return result;
}

class ListService {
    constructor(pool, hub) {
        this.pool = pool;
        this.hub = hub;
    }

    async overview(userId) {
        const [rows] = await this.pool.execute(
            `SELECT l.id, l.owner_id AS ownerId, u.username AS ownerName, l.name, l.description, l.visibility,
                    l.share_token AS shareToken, l.version, l.created_at AS createdAt, l.updated_at AS updatedAt,
                    IF(l.owner_id = ?, 'owner', p.role) AS role,
                    (SELECT COUNT(*) FROM list_items i WHERE i.list_id = l.id) AS total,
                    (SELECT COUNT(*) FROM list_items i WHERE i.list_id = l.id AND i.done = 1) AS done
             FROM lists l
             JOIN users u ON u.id = l.owner_id
             LEFT JOIN list_permissions p ON p.list_id = l.id AND p.user_id = ?
             WHERE l.owner_id = ? OR p.user_id IS NOT NULL
             ORDER BY l.updated_at DESC, l.id`,
            [userId, userId, userId],
        );
        return rows.map((r) => ({ ...present(r, r.role), total: r.total, done: r.done }));
    }

    /** List including items, read from one consistent database snapshot */
    async get(ref) {
        return withTransaction(this.pool, async (conn) => {
            const { list, role } = await requireList(conn, ref, 'read');
            return { ...present(list, role), items: await itemsOf(conn, list.id) };
        });
    }

    async create(userId, { name, description, visibility }) {
        const id = crypto.randomUUID();
        await withTransaction(this.pool, async (conn) => {
            const [[{ n }]] = await conn.execute('SELECT COUNT(*) AS n FROM lists WHERE owner_id = ?', [userId]);
            if (n >= MAX_LISTS_PER_USER) {
                throw badRequest('LIMIT_REACHED', `Du kannst höchstens ${MAX_LISTS_PER_USER} Listen anlegen.`);
            }
            await conn.execute(
                `INSERT INTO lists (id, owner_id, name, description, visibility, share_token, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
                [id, userId, name, description, visibility, visibility === 'public' ? newToken() : null],
            );
        });
        await this.hub.listChanged(id);
        return this.get({ listId: id, userId });
    }

    /** changes: { name?, description?, visibility?, removeMembers? } */
    async update(userId, listId, changes) {
        const removed = await withTransaction(this.pool, async (conn) => {
            const { list } = await requireList(conn, { listId, userId }, 'manage', { lock: true });
            const next = {
                name: changes.name ?? list.name,
                description: changes.description === undefined ? list.description : changes.description,
                visibility: changes.visibility ?? list.visibility,
            };
            let removedIds = [];
            if (next.visibility === 'private' && list.visibility !== 'private') {
                const [members] = await conn.execute('SELECT user_id AS id FROM list_permissions WHERE list_id = ?', [listId]);
                if (members.length && !changes.removeMembers) {
                    throw conflict('HAS_MEMBERS', 'Die Liste ist noch mit anderen geteilt. Beim Umstellen auf „Privat“ verlieren sie den Zugriff.', {
                        members: members.length,
                    });
                }
                await conn.execute('DELETE FROM list_permissions WHERE list_id = ?', [listId]);
                removedIds = members.map((m) => m.id);
            }
            const token = next.visibility === 'public' ? (list.shareToken ?? newToken()) : null;
            await conn.execute(
                `UPDATE lists SET name = ?, description = ?, visibility = ?, share_token = ?,
                        version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
                [next.name, next.description, next.visibility, token, listId],
            );
            return removedIds;
        });
        await this.hub.listChanged(listId, removed);
        return this.get({ listId, userId });
    }

    async remove(userId, listId) {
        const members = await withTransaction(this.pool, async (conn) => {
            await requireList(conn, { listId, userId }, 'manage', { lock: true });
            const [rows] = await conn.execute('SELECT user_id AS id FROM list_permissions WHERE list_id = ?', [listId]);
            await conn.execute('DELETE FROM lists WHERE id = ?', [listId]);
            return rows.map((r) => r.id);
        });
        await this.hub.listChanged(listId, [userId, ...members]);
    }

    /** New share link, the old one becomes invalid immediately */
    async rotateLink(userId, listId) {
        await withTransaction(this.pool, async (conn) => {
            const { list } = await requireList(conn, { listId, userId }, 'manage', { lock: true });
            if (list.visibility !== 'public') throw badRequest('NOT_PUBLIC', 'Nur öffentliche Listen haben einen Freigabelink.');
            await conn.execute(
                'UPDATE lists SET share_token = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?',
                [newToken(), listId],
            );
        });
        await this.hub.listChanged(listId);
        return this.get({ listId, userId });
    }

    async members(userId, listId) {
        await requireList(this.pool, { listId, userId }, 'manage');
        const [rows] = await this.pool.execute(
            `SELECT u.id, u.username, p.role FROM list_permissions p JOIN users u ON u.id = p.user_id
             WHERE p.list_id = ? ORDER BY u.username`,
            [listId],
        );
        return rows;
    }

    async addMember(userId, listId, username, role) {
        await withTransaction(this.pool, async (conn) => {
            const { list } = await requireList(conn, { listId, userId }, 'manage', { lock: true });
            const [[target]] = await conn.execute('SELECT id FROM users WHERE username = ?', [username]);
            if (!target) throw notFound('USER_NOT_FOUND', `„${username}“ wurde nicht gefunden.`);
            if (target.id === userId) throw badRequest('IS_OWNER', 'Die Liste gehört dir bereits.');
            const [[{ n }]] = await conn.execute('SELECT COUNT(*) AS n FROM list_permissions WHERE list_id = ?', [listId]);
            if (n >= MAX_MEMBERS) throw badRequest('LIMIT_REACHED', `Eine Liste kann mit höchstens ${MAX_MEMBERS} Personen geteilt werden.`);
            await conn.execute(
                `INSERT INTO list_permissions (list_id, user_id, role, created_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3))
                 ON DUPLICATE KEY UPDATE role = ?`,
                [listId, target.id, role, role],
            );
            // The first invitation turns a private list into a shared one.
            await conn.execute(
                'UPDATE lists SET visibility = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?',
                [list.visibility === 'private' ? 'shared' : list.visibility, listId],
            );
        });
        await this.hub.listChanged(listId);
        return this.members(userId, listId);
    }

    async changeMember(userId, listId, memberId, role) {
        await withTransaction(this.pool, async (conn) => {
            await requireList(conn, { listId, userId }, 'manage', { lock: true });
            const [rows] = await conn.execute('SELECT 1 FROM list_permissions WHERE list_id = ? AND user_id = ?', [listId, memberId]);
            if (!rows.length) throw memberNotFound();
            await conn.execute('UPDATE list_permissions SET role = ? WHERE list_id = ? AND user_id = ?', [role, listId, memberId]);
            await touch(conn, listId);
        });
        await this.hub.listChanged(listId);
        return this.members(userId, listId);
    }

    /** Owners revoke access; members can leave the list themselves. */
    async removeMember(userId, listId, memberId) {
        await withTransaction(this.pool, async (conn) => {
            const { role } = await requireList(conn, { listId, userId }, 'read', { lock: true });
            if (role !== 'owner' && memberId !== userId) throw forbidden();
            const [result] = await conn.execute('DELETE FROM list_permissions WHERE list_id = ? AND user_id = ?', [listId, memberId]);
            if (!result.affectedRows) throw memberNotFound();
            await touch(conn, listId);
        });
        await this.hub.listChanged(listId, [memberId]);
    }
}

const memberNotFound = () => notFound('MEMBER_NOT_FOUND', 'Diese Person hat keinen Zugriff auf die Liste.');

async function touch(conn, listId) {
    await conn.execute('UPDATE lists SET version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [listId]);
}

module.exports = { ListService };

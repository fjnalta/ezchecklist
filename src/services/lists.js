'use strict';

const crypto = require('node:crypto');
const { withTransaction } = require('../db');
const { badRequest, conflict, forbidden, notFound } = require('../errors');
const { requireList } = require('./access');
const { groupsOf } = require('./groups');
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
    if (role === 'owner' || role === 'admin') result.shareToken = list.shareToken;
    // Names are not shown to anonymous holders of a share link.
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
            `SELECT l.id, l.owner_id AS ownerId, u.display_name AS ownerName, l.name, l.description, l.visibility,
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

    /** List including groups and items, read from one consistent database snapshot */
    async get(ref) {
        return withTransaction(this.pool, async (conn) => {
            const { list, role } = await requireList(conn, ref, 'read');
            return { ...present(list, role), groups: await groupsOf(conn, list.id), items: await itemsOf(conn, list.id, ref) };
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
    async update(ref, changes) {
        const removed = await withTransaction(this.pool, async (conn) => {
            const { list } = await requireList(conn, ref, 'manage', { lock: true });
            const next = {
                name: changes.name ?? list.name,
                description: changes.description === undefined ? list.description : changes.description,
                visibility: changes.visibility ?? list.visibility,
            };
            let removedIds = [];
            if (next.visibility === 'private' && list.visibility !== 'private') {
                const [members] = await conn.execute('SELECT user_id AS id FROM list_permissions WHERE list_id = ?', [ref.listId]);
                if (members.length && !changes.removeMembers) {
                    throw conflict('HAS_MEMBERS', 'Die Liste ist noch mit anderen geteilt. Beim Umstellen auf „Privat“ verlieren sie den Zugriff.', {
                        members: members.length,
                    });
                }
                await conn.execute('DELETE FROM list_permissions WHERE list_id = ?', [ref.listId]);
                removedIds = members.map((m) => m.id);
            }
            const token = next.visibility === 'public' ? (list.shareToken ?? newToken()) : null;
            await conn.execute(
                `UPDATE lists SET name = ?, description = ?, visibility = ?, share_token = ?,
                        version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
                [next.name, next.description, next.visibility, token, ref.listId],
            );
            return removedIds;
        });
        await this.hub.listChanged(ref.listId, removed);
        return this.get(ref);
    }

    async remove(ref) {
        const informed = await withTransaction(this.pool, async (conn) => {
            const { list } = await requireList(conn, ref, 'manage', { lock: true });
            const [rows] = await conn.execute('SELECT user_id AS id FROM list_permissions WHERE list_id = ?', [ref.listId]);
            await conn.execute('DELETE FROM lists WHERE id = ?', [ref.listId]);
            return [list.ownerId, ...rows.map((r) => r.id)];
        });
        await this.hub.listChanged(ref.listId, informed);
    }

    /** New share link, the old one becomes invalid immediately */
    async rotateLink(ref) {
        await withTransaction(this.pool, async (conn) => {
            const { list } = await requireList(conn, ref, 'manage', { lock: true });
            if (list.visibility !== 'public') throw badRequest('NOT_PUBLIC', 'Nur öffentliche Listen haben einen Freigabelink.');
            await conn.execute(
                'UPDATE lists SET share_token = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?',
                [newToken(), ref.listId],
            );
        });
        await this.hub.listChanged(ref.listId);
        return this.get(ref);
    }

    async members(ref) {
        await requireList(this.pool, ref, 'manage');
        const [rows] = await this.pool.execute(
            `SELECT u.id, u.username, u.display_name AS displayName, p.role FROM list_permissions p JOIN users u ON u.id = p.user_id
             WHERE p.list_id = ? ORDER BY u.display_name, u.username`,
            [ref.listId],
        );
        return rows;
    }

    async addMember(ref, username, role) {
        await withTransaction(this.pool, async (conn) => {
            const { list } = await requireList(conn, ref, 'manage', { lock: true });
            const [[target]] = await conn.execute('SELECT id, username FROM users WHERE username = ?', [username]);
            if (!target) throw notFound('USER_NOT_FOUND', `„${username}“ wurde nicht gefunden.`);
            if (target.id === list.ownerId) throw badRequest('IS_OWNER', `Die Liste gehört „${target.username}“ bereits.`);
            const [[{ n }]] = await conn.execute('SELECT COUNT(*) AS n FROM list_permissions WHERE list_id = ?', [ref.listId]);
            if (n >= MAX_MEMBERS) throw badRequest('LIMIT_REACHED', `Eine Liste kann mit höchstens ${MAX_MEMBERS} Personen geteilt werden.`);
            await conn.execute(
                `INSERT INTO list_permissions (list_id, user_id, role, created_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3))
                 ON DUPLICATE KEY UPDATE role = ?`,
                [ref.listId, target.id, role, role],
            );
            // The first invitation turns a private list into a shared one.
            await conn.execute(
                'UPDATE lists SET visibility = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?',
                [list.visibility === 'private' ? 'shared' : list.visibility, ref.listId],
            );
        });
        await this.hub.listChanged(ref.listId);
        return this.members(ref);
    }

    async changeMember(ref, memberId, role) {
        await withTransaction(this.pool, async (conn) => {
            await requireList(conn, ref, 'manage', { lock: true });
            const [rows] = await conn.execute('SELECT 1 FROM list_permissions WHERE list_id = ? AND user_id = ?', [ref.listId, memberId]);
            if (!rows.length) throw memberNotFound();
            await conn.execute('UPDATE list_permissions SET role = ? WHERE list_id = ? AND user_id = ?', [role, ref.listId, memberId]);
            await touch(conn, ref.listId);
        });
        await this.hub.listChanged(ref.listId);
        return this.members(ref);
    }

    /** Managers revoke access; members can leave the list themselves. */
    async removeMember(ref, memberId) {
        await withTransaction(this.pool, async (conn) => {
            const { can } = await requireList(conn, ref, 'read', { lock: true });
            if (!can.manage && memberId !== ref.userId) throw forbidden();
            const [result] = await conn.execute('DELETE FROM list_permissions WHERE list_id = ? AND user_id = ?', [ref.listId, memberId]);
            if (!result.affectedRows) throw memberNotFound();
            await touch(conn, ref.listId);
        });
        await this.hub.listChanged(ref.listId, [memberId]);
    }
}

const memberNotFound = () => notFound('MEMBER_NOT_FOUND', 'Diese Person hat keinen Zugriff auf die Liste.');

async function touch(conn, listId) {
    await conn.execute('UPDATE lists SET version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [listId]);
}

module.exports = { ListService };

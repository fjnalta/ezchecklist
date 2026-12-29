'use strict';

const crypto = require('node:crypto');
const { withTransaction } = require('../db');
const { badRequest, forbidden, notFound } = require('../errors');

const PAGE_SIZE = 50;

/** Search text for LIKE, with the wildcards of the user taken literally */
const like = (search) => `%${search.replace(/[\\%_]/g, '\\$&')}%`;
const newPassword = () => crypto.randomBytes(12).toString('base64url');

/** User and list administration. The routes make sure that only administrators get here. */
class AdminService {
    constructor(pool, { users, store, hub, log }) {
        this.pool = pool;
        this.users = users;
        this.store = store;
        this.hub = hub;
        this.log = log;
    }

    async listUsers(search, page) {
        const where = 'u.username LIKE ? OR u.display_name LIKE ?';
        const params = [like(search), like(search)];
        const [[{ total }]] = await this.pool.execute(`SELECT COUNT(*) AS total FROM users u WHERE ${where}`, params);
        const [rows] = await this.pool.execute(
            `SELECT u.id, u.username, u.display_name AS displayName, u.is_admin AS isAdmin, u.disabled, u.created_at AS createdAt,
                    (SELECT COUNT(*) FROM lists l WHERE l.owner_id = u.id) AS lists
             FROM users u WHERE ${where} ORDER BY u.username, u.id ${pageClause(page)}`,
            params,
        );
        return { total, pageSize: PAGE_SIZE, users: rows.map((r) => ({ ...r, isAdmin: Boolean(r.isAdmin), disabled: Boolean(r.disabled) })) };
    }

    async listLists(search, page) {
        const where = 'l.name LIKE ? OR u.username LIKE ? OR u.display_name LIKE ?';
        const params = [like(search), like(search), like(search)];
        const [[{ total }]] = await this.pool.execute(
            `SELECT COUNT(*) AS total FROM lists l JOIN users u ON u.id = l.owner_id WHERE ${where}`, params,
        );
        const [rows] = await this.pool.execute(
            `SELECT l.id, l.name, u.display_name AS owner, u.username AS ownerUsername, l.visibility, l.updated_at AS updatedAt,
                    (SELECT COUNT(*) FROM list_items i WHERE i.list_id = l.id) AS total,
                    (SELECT COUNT(*) FROM list_items i WHERE i.list_id = l.id AND i.done = 1) AS done,
                    (SELECT COUNT(*) FROM list_permissions p WHERE p.list_id = l.id) AS members
             FROM lists l JOIN users u ON u.id = l.owner_id
             WHERE ${where} ORDER BY l.updated_at DESC, l.id ${pageClause(page)}`,
            params,
        );
        return { total, pageSize: PAGE_SIZE, lists: rows };
    }

    /** Works even if registration is disabled. The password is only ever returned here. */
    async createUser(actor, username) {
        const password = newPassword();
        const user = await this.users.create({ username, password });
        this.audit(actor, `Konto "${user.username}" angelegt`);
        return { user, password };
    }

    async resetPassword(actor, userId) {
        const password = newPassword();
        const target = await this.change(actor, userId, async () => {});
        await this.users.setPassword(userId, password);
        await this.signOut(userId);
        this.audit(actor, `Passwort von "${target.username}" zurückgesetzt`);
        return { password };
    }

    /** changes: { isAdmin?, disabled? } */
    async updateUser(actor, userId, changes) {
        const target = await this.change(actor, userId, async (conn, user) => {
            await conn.execute('UPDATE users SET is_admin = ?, disabled = ? WHERE id = ?', [
                Number(changes.isAdmin ?? user.is_admin), Number(changes.disabled ?? user.disabled), userId,
            ]);
        });
        if (changes.disabled) await this.signOut(userId);
        // The streams know whether their user is an administrator, so they have to reconnect.
        else this.hub.closeUser(userId);
        if (changes.isAdmin !== undefined) this.audit(actor, `Admin-Rechte von "${target.username}" ${changes.isAdmin ? 'vergeben' : 'entzogen'}`);
        if (changes.disabled !== undefined) this.audit(actor, `Konto "${target.username}" ${changes.disabled ? 'gesperrt' : 'entsperrt'}`);
    }

    /** Deletes the account together with all of its lists. */
    async deleteUser(actor, userId) {
        let affected = [];
        const target = await this.change(actor, userId, async (conn) => {
            const [rows] = await conn.execute(
                `SELECT l.id, p.user_id AS member FROM lists l LEFT JOIN list_permissions p ON p.list_id = l.id
                 WHERE l.owner_id = ? FOR UPDATE`,
                [userId],
            );
            affected = rows;
            await conn.execute('DELETE FROM users WHERE id = ?', [userId]);
        });
        this.hub.closeUser(userId);
        const members = new Map();
        for (const { id, member } of affected) members.set(id, [...(members.get(id) ?? []), ...(member ? [member] : [])]);
        for (const [listId, ids] of members) await this.hub.listChanged(listId, ids);
        this.audit(actor, `Konto "${target.username}" mit ${members.size} Liste(n) gelöscht`);
    }

    /**
     * Frame for changes to an account. Administrators cannot change themselves
     * and must still be an administrator once they hold the lock. Two
     * administrators can therefore never remove each other at the same time, and
     * at least one always remains.
     */
    async change(actor, userId, fn) {
        if (actor.id === userId) throw badRequest('IS_SELF', 'Dein eigenes Konto kannst du hier nicht ändern.');
        return withTransaction(this.pool, async (conn) => {
            const [admins] = await conn.execute('SELECT id FROM users WHERE is_admin = 1 AND disabled = 0 ORDER BY id FOR UPDATE');
            if (!admins.some((a) => a.id === actor.id)) throw forbidden();
            const [[user]] = await conn.execute('SELECT id, username, is_admin, disabled FROM users WHERE id = ? FOR UPDATE', [userId]);
            if (!user) throw notFound('USER_NOT_FOUND', 'Dieses Konto gibt es nicht mehr.');
            await fn(conn, user);
            return user;
        });
    }

    async signOut(userId) {
        await this.store.destroyUser(userId);
        this.hub.closeUser(userId);
    }

    audit(actor, text) {
        this.log.info(`[Verwaltung] ${actor.username}: ${text}`);
    }
}

// Prepared statements do not reliably accept LIMIT as parameter; page is a validated integer.
const pageClause = (page) => `LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`;

module.exports = { AdminService };

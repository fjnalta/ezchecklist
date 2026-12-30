'use strict';

const HEARTBEAT_MS = 25000;

/**
 * Broadcasts change notifications via Server-Sent Events.
 *
 * List contents are never pushed, only "list X is now at version N". Clients
 * then refetch through the regular API, so every delivery of data goes through
 * the normal permission check.
 */
class RealtimeHub {
    constructor(pool, { log = console } = {}) {
        this.pool = pool;
        this.log = log;
        this.connections = new Set();
        this.timer = setInterval(() => {
            for (const c of this.connections) c.res.write(': ping\n\n');
        }, HEARTBEAT_MS);
        this.timer.unref();
    }

    countByIp(ip) {
        let n = 0;
        for (const c of this.connections) if (c.ip === ip) n++;
        return n;
    }

    /** share: { listId, token } when connected through a share link */
    connect(req, res, { userId = null, isAdmin = false, sessionId = null, share = null }) {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        const connection = { res, userId, isAdmin, sessionId, share, ip: req.ip };
        this.connections.add(connection);
        const remove = () => this.connections.delete(connection);
        res.on('close', remove);
        res.on('error', remove);
        res.write('retry: 3000\nevent: ready\ndata: {}\n\n');
    }

    send(connection, event, data) {
        connection.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }

    /**
     * Call after commit. alsoNotify holds users who just lost access and need
     * to find out about it.
     */
    async listChanged(listId, alsoNotify = []) {
        try {
            const [rows] = await this.pool.execute(
                `SELECT l.version, l.share_token AS token, l.owner_id AS userId FROM lists l WHERE l.id = ?
                 UNION ALL
                 SELECT l.version, l.share_token, p.user_id FROM lists l
                 JOIN list_permissions p ON p.list_id = l.id WHERE l.id = ?`,
                [listId, listId],
            );
            const users = new Set([...rows.map((r) => r.userId), ...alsoNotify]);
            const message = { id: listId, version: rows[0]?.version ?? null };
            const token = rows[0]?.token ?? null;
            for (const c of [...this.connections]) {
                const viaShare = c.share?.listId === listId;
                if (!viaShare && !users.has(c.userId)) {
                    // Administrators may have any list open without being part of it.
                    if (c.isAdmin) this.send(c, 'foreign-list', message);
                    continue;
                }
                this.send(c, 'list', message);
                if (viaShare && c.share.token !== token) {
                    c.share = null; // link has been revoked
                    if (!c.userId) c.res.end();
                }
            }
        } catch (err) {
            // The change itself is stored; clients catch up on their next fetch.
            this.log.error('Echtzeit-Benachrichtigung fehlgeschlagen:', err);
        }
    }

    /**
     * Call after somebody changed their display name. Lists show the names of
     * their owner and of those who checked items off or reset them, so the other devices of
     * this person and everybody who sees such a list refetch what they show.
     */
    async nameChanged(userId) {
        try {
            const [rows] = await this.pool.execute(
                `SELECT p.user_id AS id FROM list_permissions p JOIN lists l ON l.id = p.list_id WHERE l.owner_id = ?
                 UNION
                 SELECT p.user_id FROM list_permissions p JOIN list_items i ON i.list_id = p.list_id WHERE ? IN (i.done_by, i.reset_by)
                 UNION
                 SELECT l.owner_id FROM lists l JOIN list_items i ON i.list_id = l.id WHERE ? IN (i.done_by, i.reset_by)`,
                [userId, userId, userId],
            );
            const users = new Set([userId, ...rows.map((r) => r.id)]);
            for (const c of [...this.connections]) {
                if (c.isAdmin || users.has(c.userId)) this.send(c, 'names', {});
            }
        } catch (err) {
            this.log.error('Echtzeit-Benachrichtigung fehlgeschlagen:', err);
        }
    }

    closeSession(sessionId) {
        for (const c of [...this.connections]) if (c.sessionId === sessionId) c.res.end();
    }

    /** Closes all streams of a user, except those of keepSessionId */
    closeUser(userId, keepSessionId = null) {
        for (const c of [...this.connections]) {
            if (c.userId === userId && c.sessionId !== keepSessionId) c.res.end();
        }
    }

    close() {
        clearInterval(this.timer);
        for (const c of [...this.connections]) c.res.end();
    }
}

module.exports = { RealtimeHub };

'use strict';

const crypto = require('node:crypto');
const session = require('express-session');

const hash = (sid) => crypto.createHash('sha256').update(sid).digest('hex');

/**
 * express-session store on top of the existing mysql2 pool. Only the hash of
 * the session id is persisted.
 *
 * After login an existing session is only ever extended (renewedAt). That is a
 * plain UPDATE, so a concurrent request cannot resurrect a session that has
 * just been logged out.
 */
class MySqlSessionStore extends session.Store {
    constructor(pool) {
        super();
        this.pool = pool;
    }

    get(sid, cb) {
        this.pool.execute(
            'SELECT data FROM sessions WHERE id_hash = ? AND expires_at > UTC_TIMESTAMP(3)',
            [hash(sid)],
        ).then(([rows]) => (rows.length ? JSON.parse(rows[0].data) : null)).then((s) => cb(null, s), cb);
    }

    set(sid, sess, cb = () => {}) {
        const data = JSON.stringify(sess);
        const expires = new Date(sess.cookie.expires);
        // express-session saves a new session twice (explicit save() and at the end of the request).
        const query = sess.renewedAt
            ? this.pool.execute('UPDATE sessions SET data = ?, expires_at = ? WHERE id_hash = ?', [data, expires, hash(sid)])
            : this.pool.execute(
                `INSERT INTO sessions (id_hash, user_id, data, created_at, expires_at)
                 VALUES (?, ?, ?, UTC_TIMESTAMP(3), ?) AS new
                 ON DUPLICATE KEY UPDATE user_id = new.user_id, data = new.data, expires_at = new.expires_at`,
                [hash(sid), sess.userId ?? null, data, expires],
            );
        query.then(() => cb(null), cb);
    }

    destroy(sid, cb = () => {}) {
        this.pool.execute('DELETE FROM sessions WHERE id_hash = ?', [hash(sid)]).then(() => cb(null), cb);
    }

    /** Signs a user out everywhere, except in the session keepSid */
    async destroyUser(userId, keepSid = '') {
        await this.pool.execute('DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?', [userId, hash(keepSid)]);
    }
}

module.exports = { MySqlSessionStore };

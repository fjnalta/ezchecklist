'use strict';

const crypto = require('node:crypto');
const argon2 = require('argon2');
const { withTransaction } = require('../db');
const { HttpError, conflict } = require('../errors');

const ARGON = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 };

class UserService {
    constructor(pool, captcha) {
        this.pool = pool;
        this.captcha = captcha;
        // Compared against for unknown users so response times reveal nothing
        this.dummyHash = argon2.hash(crypto.randomBytes(16), ARGON);
    }

    async register({ username, displayName, password, captchaId, captchaAnswer }) {
        await this.captcha.verify(captchaId, captchaAnswer);
        const [taken] = await this.pool.execute('SELECT 1 FROM users WHERE username = ?', [username]);
        if (taken.length) throw usernameTaken();

        return this.create({ username, displayName, password }, (conn) => this.captcha.consume(conn, captchaId));
    }

    /** within(conn) runs in the same transaction and can prevent the creation by throwing. */
    async create({ username, displayName = username, password }, within = async () => {}) {
        const id = crypto.randomUUID();
        const passwordHash = await argon2.hash(password, ARGON);
        try {
            await withTransaction(this.pool, async (conn) => {
                await within(conn);
                await conn.execute(
                    'INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))',
                    [id, username, displayName, passwordHash],
                );
            });
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') throw usernameTaken();
            throw err;
        }
        return present({ id, username, display_name: displayName });
    }

    async authenticate(username, password) {
        const valid = typeof username === 'string' && username.length <= 64
            && typeof password === 'string' && password.length <= 256;
        const [rows] = valid
            ? await this.pool.execute('SELECT id, username, display_name, password_hash, is_admin, disabled FROM users WHERE username = ?', [username.trim()])
            : [[]];
        const user = rows[0];
        const ok = await argon2.verify(user ? user.password_hash : await this.dummyHash, valid ? password : '');
        if (!user || !ok) {
            throw new HttpError(401, 'INVALID_CREDENTIALS', 'Benutzername oder Passwort ist falsch.');
        }
        // Only revealed to someone who knows the password
        if (user.disabled) throw new HttpError(403, 'ACCOUNT_DISABLED', 'Dieses Konto wurde gesperrt.');
        if (argon2.needsRehash(user.password_hash, ARGON)) await this.setPassword(user.id, password);
        return present(user);
    }

    /** Used for every request, so locking an account takes effect immediately. */
    async findActive(id) {
        const [rows] = await this.pool.execute('SELECT id, username, display_name, is_admin FROM users WHERE id = ? AND disabled = 0', [id]);
        return rows.length ? present(rows[0]) : null;
    }

    async setDisplayName(id, displayName) {
        await this.pool.execute('UPDATE users SET display_name = ? WHERE id = ?', [displayName, id]);
    }

    async setPassword(id, password) {
        await this.pool.execute('UPDATE users SET password_hash = ? WHERE id = ?', [await argon2.hash(password, ARGON), id]);
    }
}

const present = (row) => ({ id: row.id, username: row.username, displayName: row.display_name, isAdmin: Boolean(row.is_admin) });

const usernameTaken = () => conflict('USERNAME_TAKEN', 'Dieser Benutzername ist bereits vergeben.', { field: 'username' });

module.exports = { UserService };

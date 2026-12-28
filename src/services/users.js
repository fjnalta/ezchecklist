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

    async register({ username, password, captchaId, captchaAnswer }) {
        await this.captcha.verify(captchaId, captchaAnswer);
        const [taken] = await this.pool.execute('SELECT 1 FROM users WHERE username = ?', [username]);
        if (taken.length) throw usernameTaken();

        const id = crypto.randomUUID();
        const passwordHash = await argon2.hash(password, ARGON);
        try {
            await withTransaction(this.pool, async (conn) => {
                await this.captcha.consume(conn, captchaId);
                await conn.execute(
                    'INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3))',
                    [id, username, passwordHash],
                );
            });
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') throw usernameTaken();
            throw err;
        }
        return { id, username };
    }

    async authenticate(username, password) {
        const valid = typeof username === 'string' && username.length <= 64
            && typeof password === 'string' && password.length <= 256;
        const [rows] = valid
            ? await this.pool.execute('SELECT id, username, password_hash FROM users WHERE username = ?', [username.trim()])
            : [[]];
        const user = rows[0];
        const ok = await argon2.verify(user ? user.password_hash : await this.dummyHash, valid ? password : '');
        if (!user || !ok) {
            throw new HttpError(401, 'INVALID_CREDENTIALS', 'Benutzername oder Passwort ist falsch.');
        }
        if (argon2.needsRehash(user.password_hash, ARGON)) await this.setPassword(user.id, password);
        return { id: user.id, username: user.username };
    }

    async findById(id) {
        const [rows] = await this.pool.execute('SELECT id, username FROM users WHERE id = ?', [id]);
        return rows[0] ?? null;
    }

    async setPassword(id, password) {
        await this.pool.execute('UPDATE users SET password_hash = ? WHERE id = ?', [await argon2.hash(password, ARGON), id]);
    }
}

const usernameTaken = () => conflict('USERNAME_TAKEN', 'Dieser Benutzername ist bereits vergeben.', { field: 'username' });

module.exports = { UserService };

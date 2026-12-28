'use strict';

/**
 * Sets a random new password and signs out all devices:
 *   docker compose exec app node src/cli/reset-password.js <username>
 */
const crypto = require('node:crypto');
const { loadConfig } = require('../config');
const { createPool } = require('../db');
const { UserService } = require('../services/users');

async function main() {
    const username = process.argv[2];
    if (!username) {
        console.error('Aufruf: node src/cli/reset-password.js <benutzername>');
        return 1;
    }
    const pool = createPool(loadConfig().db);
    try {
        const [[user]] = await pool.execute('SELECT id, username FROM users WHERE username = ?', [username]);
        if (!user) {
            console.error(`Benutzer "${username}" wurde nicht gefunden.`);
            return 1;
        }
        const password = crypto.randomBytes(12).toString('base64url');
        await new UserService(pool).setPassword(user.id, password);
        await pool.execute('DELETE FROM sessions WHERE user_id = ?', [user.id]);
        console.info(`Neues Passwort für ${user.username}: ${password}`);
        console.info('Bitte nach der Anmeldung unter „Einstellungen“ ändern.');
        return 0;
    } finally {
        await pool.end();
    }
}

main().then((code) => { process.exitCode = code; }, (err) => {
    console.error(err);
    process.exitCode = 1;
});

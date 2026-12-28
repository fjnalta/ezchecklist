'use strict';

/**
 * Grants or revokes administrator rights:
 *   docker compose exec app node src/cli/set-admin.js <username> [--revoke]
 */
const { loadConfig } = require('../config');
const { createPool } = require('../db');

async function main() {
    const args = process.argv.slice(2);
    const revoke = args.includes('--revoke');
    const [username, ...rest] = args.filter((a) => a !== '--revoke');
    if (!username || rest.length) {
        console.error('Aufruf: node src/cli/set-admin.js <benutzername> [--revoke]');
        return 1;
    }
    const pool = createPool(loadConfig().db);
    try {
        const [[user]] = await pool.execute('SELECT id, username FROM users WHERE username = ?', [username]);
        if (!user) {
            console.error(`Benutzer "${username}" wurde nicht gefunden.`);
            return 1;
        }
        await pool.execute('UPDATE users SET is_admin = ? WHERE id = ?', [revoke ? 0 : 1, user.id]);
        console.info(revoke ? `${user.username} ist kein Admin mehr.` : `${user.username} ist jetzt Admin.`);
        return 0;
    } finally {
        await pool.end();
    }
}

main().then((code) => { process.exitCode = code; }, (err) => {
    console.error(err);
    process.exitCode = 1;
});

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { connectionOptions } = require('./db');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * Applies all missing migrations in file name order. Files that were already
 * applied never run again; a named lock keeps two instances that start at the
 * same time from colliding.
 */
async function migrate(dbConfig, { dir = MIGRATIONS_DIR, log = console } = {}) {
    const conn = await mysql.createConnection({ ...connectionOptions(dbConfig), multipleStatements: true });
    const lockName = `ezchecklist:${dbConfig.database}`.slice(0, 64);
    try {
        const [[lock]] = await conn.query('SELECT GET_LOCK(?, 60) AS ok', [lockName]);
        if (lock.ok !== 1) throw new Error('Migrations-Lock konnte nicht geholt werden.');

        await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
            name VARCHAR(190) NOT NULL PRIMARY KEY,
            applied_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

        const [rows] = await conn.query('SELECT name FROM schema_migrations');
        const applied = new Set(rows.map((r) => r.name));
        const files = fs.readdirSync(dir).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
        const executed = [];
        for (const file of files) {
            if (applied.has(file)) continue;
            await conn.query(fs.readFileSync(path.join(dir, file), 'utf8'));
            await conn.query('INSERT INTO schema_migrations (name, applied_at) VALUES (?, UTC_TIMESTAMP())', [file]);
            log.info(`Migration eingespielt: ${file}`);
            executed.push(file);
        }
        return executed;
    } finally {
        // Closing the connection also releases the lock.
        await conn.end();
    }
}

module.exports = { migrate, MIGRATIONS_DIR };

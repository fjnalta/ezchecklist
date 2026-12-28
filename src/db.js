'use strict';

const mysql = require('mysql2/promise');

/**
 * MySQL 9 only supports caching_sha2_password (mysql_native_password has been
 * removed). On the first login of a user that method needs either TLS or the
 * server's public RSA key. Fetching that key over an unencrypted connection
 * would hand the password to anyone in between, which is why mysql2 refuses it
 * ("needs the server's RSA public key") unless allowPublicKeyRetrieval is set.
 * We do not work around that but always use TLS.
 */
function connectionOptions(dbConfig) {
    return {
        host: dbConfig.host,
        port: dbConfig.port,
        user: dbConfig.user,
        password: dbConfig.password,
        database: dbConfig.database,
        ssl: dbConfig.ssl,
        charset: 'utf8mb4_0900_ai_ci',
        timezone: 'Z',
    };
}

function createPool(dbConfig) {
    return mysql.createPool({
        ...connectionOptions(dbConfig),
        connectionLimit: dbConfig.connectionLimit,
        waitForConnections: true,
        enableKeepAlive: true,
    });
}

const RETRYABLE = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

/** Runs fn in a transaction and retries it on deadlocks. */
async function withTransaction(pool, fn, attempts = 3) {
    for (let attempt = 1; ; attempt++) {
        const conn = await pool.getConnection();
        try {
            await conn.beginTransaction();
            const result = await fn(conn);
            await conn.commit();
            conn.release();
            return result;
        } catch (err) {
            try {
                await conn.rollback();
                conn.release();
            } catch {
                conn.destroy();
            }
            if (!RETRYABLE.has(err.code) || attempt >= attempts) throw err;
        }
    }
}

// Errors that will not go away by waiting
const FATAL = new Set(['ER_ACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'HANDSHAKE_SSL_ERROR', 'HANDSHAKE_NO_SSL_SUPPORT']);

async function waitForDatabase(dbConfig, { timeoutMs = 90000, intervalMs = 2000, log = console } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        try {
            const conn = await mysql.createConnection({ ...connectionOptions(dbConfig), connectTimeout: 5000 });
            await conn.query('SELECT 1');
            await conn.end();
            return;
        } catch (err) {
            if (FATAL.has(err.code) || Date.now() > deadline) throw err;
            log.info(`Warte auf Datenbank ${dbConfig.host}:${dbConfig.port} (${err.code || err.message})`);
            await new Promise((resolve) => setTimeout(resolve, intervalMs));
        }
    }
}

module.exports = { createPool, connectionOptions, withTransaction, waitForDatabase };

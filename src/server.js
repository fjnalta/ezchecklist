'use strict';

const { loadConfig, ConfigError } = require('./config');
const { createPool, waitForDatabase } = require('./db');
const { migrate } = require('./migrate');
const { createApp } = require('./app');

const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;

async function main() {
    const config = loadConfig();
    await waitForDatabase(config.db);
    await migrate(config.db);

    const pool = createPool(config.db);
    const { app, hub, cleanup } = createApp({ config, pool });
    const server = app.listen(config.port, (err) => {
        if (err) throw err;
        console.info(`ezChecklist läuft auf Port ${server.address().port}`);
    });

    const runCleanup = () => cleanup().catch((err) => console.error('Aufräumen fehlgeschlagen:', err));
    runCleanup();
    const timer = setInterval(runCleanup, CLEANUP_INTERVAL_MS);

    let stopping = false;
    const shutdown = (signal) => {
        if (stopping) return;
        stopping = true;
        console.info(`${signal} empfangen, fahre herunter ...`);
        clearInterval(timer);
        hub.close();
        // Finish running requests, then close the connections
        server.close(async () => {
            await pool.end();
            process.exit(0);
        });
        server.closeIdleConnections();
        setTimeout(() => process.exit(1), 8000).unref();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
    if (err instanceof ConfigError) console.error(`Konfigurationsfehler: ${err.message}`);
    else console.error('Start fehlgeschlagen:', err);
    process.exit(1);
});

'use strict';

const fs = require('node:fs');

class ConfigError extends Error {}

function bool(value, fallback) {
    if (value === undefined || value === '') return fallback;
    if (/^(1|true|yes|on)$/i.test(value)) return true;
    if (/^(0|false|no|off)$/i.test(value)) return false;
    throw new ConfigError(`Ungültiger Wahrheitswert: "${value}"`);
}

function int(name, value, fallback, min, max) {
    if (value === undefined || value === '') return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) {
        throw new ConfigError(`${name} muss eine ganze Zahl zwischen ${min} und ${max} sein.`);
    }
    return n;
}

function required(env, name) {
    if (!env[name]) throw new ConfigError(`Die Umgebungsvariable ${name} fehlt.`);
    return env[name];
}

/**
 * TRUST_PROXY: false (default), the number of proxies (e.g. 1) or a
 * comma-separated list of addresses/subnets. "true" is rejected on purpose
 * because it would let every client make up its own IP address.
 */
function trustProxy(value) {
    if (value === undefined || value === '' || /^(false|0|no|off)$/i.test(value)) return false;
    if (/^(true|yes|on)$/i.test(value)) {
        throw new ConfigError('TRUST_PROXY=true ist unsicher. Bitte die Anzahl der Reverse Proxys angeben, z. B. TRUST_PROXY=1.');
    }
    if (/^\d+$/.test(value)) return Number(value);
    return value.split(',').map((s) => s.trim());
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

/** The database connection is always encrypted (reasons: see src/db.js). */
function dbSsl(env, host) {
    const mode = (env.DB_SSL || 'verify-ca').toLowerCase();
    if (mode === 'verify-ca') {
        const file = required(env, 'DB_SSL_CA');
        try {
            return { ca: fs.readFileSync(file, 'utf8'), rejectUnauthorized: true };
        } catch (err) {
            throw new ConfigError(`DB_SSL_CA kann nicht gelesen werden: ${err.message}`);
        }
    }
    if (mode === 'local') {
        // Encrypted, but without verifying the server. Only safe if nobody can sit in between.
        if (!LOOPBACK.has(host)) throw new ConfigError('DB_SSL=local ist nur für eine Datenbank auf demselben Rechner erlaubt.');
        return { rejectUnauthorized: false };
    }
    throw new ConfigError('DB_SSL muss "verify-ca" oder "local" sein.');
}

function loadConfig(env = process.env) {
    const sessionSecret = required(env, 'SESSION_SECRET');
    if (sessionSecret.length < 32) {
        throw new ConfigError('SESSION_SECRET muss mindestens 32 Zeichen lang sein (z. B. "openssl rand -hex 32").');
    }

    let appOrigin = null;
    if (env.APP_URL) {
        try {
            appOrigin = new URL(env.APP_URL).origin;
        } catch {
            throw new ConfigError('APP_URL ist keine gültige URL (Beispiel: https://checklist.ezlife.eu).');
        }
    }

    const dbHost = env.DB_HOST || '127.0.0.1';

    return {
        port: int('PORT', env.PORT, 3000, 0, 65535),
        appOrigin,
        trustProxy: trustProxy(env.TRUST_PROXY),
        registrationEnabled: bool(env.REGISTRATION_ENABLED, true),
        sessionSecret,
        sessionTtlMs: int('SESSION_TTL_DAYS', env.SESSION_TTL_DAYS, 180, 1, 400) * 24 * 60 * 60 * 1000,
        db: {
            host: dbHost,
            port: int('DB_PORT', env.DB_PORT, 3306, 1, 65535),
            user: required(env, 'DB_USER'),
            password: required(env, 'DB_PASSWORD'),
            database: required(env, 'DB_NAME'),
            connectionLimit: int('DB_POOL_SIZE', env.DB_POOL_SIZE, 10, 1, 100),
            ssl: dbSsl(env, dbHost),
        },
        // Allowed requests per time window (see src/security.js)
        limits: {
            api: 900,
            captcha: 60,
            register: 10,
            loginPerIp: 50,
            loginPerIpAndUser: 10,
            loginPerUser: 100,
            invite: 60,
            streamsPerIp: 100,
        },
        captchaTtlMs: 10 * 60 * 1000,
    };
}

module.exports = { loadConfig, ConfigError };

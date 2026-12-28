'use strict';

const crypto = require('node:crypto');
const svgCaptcha = require('svg-captcha');
const { badRequest } = require('../errors');
const { isUuid } = require('../validation');

const MAX_ATTEMPTS = 5;
// Without characters that are easily confused
const CHARS = 'ABCDEFHKLMNPRTUVWXY34679';
const LENGTH = 5;

/**
 * Every challenge is its own database row with a random id that the browser
 * sends back on registration. It deliberately does NOT live in the session:
 * there, concurrent requests overwrite each other, and without a returned
 * cookie the solution is lost - both led to
 * "CAPTCHA ist falsch oder abgelaufen".
 */
class CaptchaService {
    constructor(pool, { secret, ttlMs, generateText = defaultText }) {
        this.pool = pool;
        this.secret = secret;
        this.ttlMs = ttlMs;
        this.generateText = generateText;
    }

    hash(id, answer) {
        const normalized = String(answer).replace(/\s+/g, '').toUpperCase();
        return crypto.createHmac('sha256', this.secret).update(`${id}:${normalized}`).digest('hex');
    }

    async create() {
        const id = crypto.randomUUID();
        const text = this.generateText();
        await this.pool.execute(
            'INSERT INTO captchas (id, answer_hash, expires_at) VALUES (?, ?, ?)',
            [id, this.hash(id, text), new Date(Date.now() + this.ttlMs)],
        );
        // The image is only handed out after the row has been stored.
        return { id, svg: renderSvg(text), expiresInSeconds: Math.floor(this.ttlMs / 1000) };
    }

    /** Checks the answer. Every try counts, but a typo does not use up the challenge. */
    async verify(id, answer) {
        if (!isUuid(id)) throw expired();
        if (typeof answer !== 'string' || !answer.trim() || answer.length > 32) {
            throw badRequest('CAPTCHA_WRONG', 'Bitte gib die Zeichen aus dem Bild ein.', { field: 'captchaAnswer' });
        }
        const [result] = await this.pool.execute(
            'UPDATE captchas SET attempts = attempts + 1 WHERE id = ? AND attempts < ? AND expires_at > ?',
            [id, MAX_ATTEMPTS, new Date()],
        );
        if (result.affectedRows !== 1) throw expired();
        const [[row]] = await this.pool.execute('SELECT answer_hash FROM captchas WHERE id = ?', [id]);
        if (!row) throw expired();
        if (!crypto.timingSafeEqual(Buffer.from(row.answer_hash), Buffer.from(this.hash(id, answer)))) {
            throw badRequest('CAPTCHA_WRONG', 'Die Zeichen stimmen nicht mit dem Bild überein.', { field: 'captchaAnswer' });
        }
    }

    /** Uses up the challenge exactly once, inside the registration transaction. */
    async consume(conn, id) {
        const [result] = await conn.execute('DELETE FROM captchas WHERE id = ?', [id]);
        if (result.affectedRows !== 1) throw expired();
    }
}

function expired() {
    return badRequest('CAPTCHA_EXPIRED', 'Das CAPTCHA ist abgelaufen. Bitte löse das neue Bild.', { field: 'captchaAnswer' });
}

function defaultText() {
    let s = '';
    for (let i = 0; i < LENGTH; i++) s += CHARS[crypto.randomInt(CHARS.length)];
    return s;
}

function renderSvg(text) {
    return svgCaptcha(text, { width: 200, height: 70, fontSize: 64, noise: 3, color: false, background: '#ffffff' });
}

module.exports = { CaptchaService, MAX_ATTEMPTS };

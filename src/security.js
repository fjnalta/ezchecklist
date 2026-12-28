'use strict';

const helmet = require('helmet');
const session = require('express-session');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { HttpError } = require('./errors');

function securityHeaders() {
    const base = {
        contentSecurityPolicy: {
            useDefaults: false,
            directives: {
                defaultSrc: ["'self'"],
                scriptSrc: ["'self'"],
                styleSrc: ["'self'"],
                imgSrc: ["'self'", 'data:'],
                fontSrc: ["'self'"],
                connectSrc: ["'self'"],
                manifestSrc: ["'self'"],
                workerSrc: ["'self'"],
                objectSrc: ["'none'"],
                baseUri: ["'none'"],
                formAction: ["'self'"],
                frameAncestors: ["'none'"],
            },
        },
        // Share links carry a secret in the URL that must not leak as referrer.
        referrerPolicy: { policy: 'no-referrer' },
        frameguard: { action: 'deny' },
    };
    // HSTS only over HTTPS, otherwise plain http:// access on the LAN would break.
    const secure = helmet({ ...base, hsts: { maxAge: 31536000, includeSubDomains: false } });
    const insecure = helmet({ ...base, hsts: false, originAgentCluster: false, crossOriginOpenerPolicy: false });
    return (req, res, next) => (req.secure ? secure : insecure)(req, res, next);
}

/**
 * Separate cookies for HTTP and HTTPS.
 *
 * A single cookie reproduces the old CAPTCHA/session bug: a Secure cookie is
 * never sent over HTTP, and browsers do not let an HTTP response replace an
 * existing Secure cookie of the same name.
 *
 * express-session attaches its cookie options to the store object, therefore
 * each variant needs its own store instance.
 */
function sessions({ createStore, secret, ttlMs }) {
    const make = (secure) => session({
        name: secure ? '__Host-ezchecklist' : 'ezchecklist',
        secret,
        store: createStore(),
        resave: false,
        saveUninitialized: false,
        rolling: false,
        cookie: { httpOnly: true, sameSite: 'lax', path: '/', secure, maxAge: ttlMs },
    });
    const https = make(true);
    const http = make(false);
    return (req, res, next) => (req.secure ? https : http)(req, res, next);
}

/**
 * CSRF protection without a token (a token could expire while changes are
 * waiting offline): writes need a custom header, which foreign sites can only
 * send after a CORS preflight that is never granted, and the browser must
 * report the request as same-origin.
 */
function csrfGuard({ appOrigin }) {
    const reject = () => new HttpError(403, 'CSRF', 'Die Anfrage wurde aus Sicherheitsgründen abgelehnt.');
    return (req, res, next) => {
        if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
        if (req.get('X-Requested-With') !== 'ezChecklist') return next(reject());

        const site = req.get('Sec-Fetch-Site');
        if (site) return next(site === 'same-origin' ? undefined : reject());

        const origin = req.get('Origin');
        if (origin && origin !== appOrigin) {
            let host = null;
            try {
                host = new URL(origin).host;
            } catch { /* "null" or malformed */ }
            if (!host || host !== req.host) return next(reject());
        }
        next();
    };
}

function limiters(limits) {
    const minute = 60 * 1000;
    const ip = (req) => ipKeyGenerator(req.ip);
    const user = (req) => String(req.body?.username ?? '').trim().toLowerCase().slice(0, 64);
    const make = (limit, windowMs, message, extra = {}) => rateLimit({
        limit,
        windowMs,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        validate: { xForwardedForHeader: false },
        keyGenerator: ip,
        handler: (req, res, next) => next(new HttpError(429, 'RATE_LIMITED', message)),
        ...extra,
    });
    const failedOnly = { skipSuccessfulRequests: true, requestWasSuccessful: (req, res) => res.statusCode !== 401 && !res.locals.authFailed };
    const loginMessage = 'Zu viele fehlgeschlagene Anmeldeversuche. Bitte warte einige Minuten.';

    return {
        api: make(limits.api, minute, 'Zu viele Anfragen. Bitte warte einen Moment.'),
        captcha: make(limits.captcha, 10 * minute, 'Zu viele CAPTCHA-Anfragen. Bitte warte einige Minuten.'),
        register: make(limits.register, 60 * minute, 'Zu viele Registrierungen von diesem Anschluss. Bitte versuche es später erneut.', {
            skipFailedRequests: true,
        }),
        login: [
            make(limits.loginPerIp, 15 * minute, loginMessage, failedOnly),
            make(limits.loginPerIpAndUser, 15 * minute, loginMessage, { ...failedOnly, keyGenerator: (req) => `${ip(req)}|${user(req)}` }),
            make(limits.loginPerUser, 60 * minute, loginMessage, { ...failedOnly, keyGenerator: user }),
        ],
        password: make(limits.loginPerIpAndUser, 15 * minute, loginMessage, { ...failedOnly, keyGenerator: (req) => req.user.id }),
        invite: make(limits.invite, 10 * minute, 'Zu viele Einladungen. Bitte warte einige Minuten.', { keyGenerator: (req) => req.user.id }),
    };
}

module.exports = { securityHeaders, sessions, csrfGuard, limiters };

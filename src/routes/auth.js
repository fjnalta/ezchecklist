'use strict';

const express = require('express');
const { promisify } = require('node:util');
const v = require('../validation');
const { HttpError, badRequest, forbidden, unauthorized } = require('../errors');

const RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

/** New session id on every login (prevents session fixation), stored before responding */
async function startSession(req, user) {
    await promisify(req.session.regenerate).call(req.session);
    req.session.userId = user.id;
    req.session.loginAt = Date.now();
    await promisify(req.session.save).call(req.session);
}

/** Loads the signed-in user from the database for every API request. */
function loadUser(users) {
    return async (req, res, next) => {
        req.user = req.session.userId ? await users.findActive(req.session.userId) : null;
        next();
    };
}

function requireUser(req, res, next) {
    next(req.user ? undefined : unauthorized());
}

function requireAdmin(req, res, next) {
    if (!req.user) return next(unauthorized());
    next(req.user.isAdmin ? undefined : forbidden('Dieser Bereich ist Administratoren vorbehalten.'));
}

function authRoutes({ users, captcha, store, hub, limit, config }) {
    const router = express.Router();

    router.get('/session', (req, res) => {
        // Active users stay signed in: extend at most once a day.
        if (req.user && Date.now() - (req.session.renewedAt ?? req.session.loginAt) > RENEW_AFTER_MS) {
            req.session.renewedAt = Date.now();
        }
        res.json({ user: req.user, registrationEnabled: config.registrationEnabled });
    });

    router.get('/captcha', limit.captcha, async (req, res) => {
        res.json(await captcha.create());
    });

    router.post('/auth/register', limit.register, async (req, res) => {
        if (!config.registrationEnabled) {
            throw new HttpError(403, 'REGISTRATION_DISABLED', 'Die Registrierung ist derzeit deaktiviert.');
        }
        const b = v.body(req, ['username', 'displayName', 'password', 'captchaId', 'captchaAnswer']);
        const username = v.username(b.username);
        // Left empty, the username is shown.
        const displayName = b.displayName ? v.displayName(b.displayName) : username;
        const password = v.newPassword(b.password, username);
        const user = await users.register({ username, displayName, password, captchaId: b.captchaId, captchaAnswer: b.captchaAnswer });
        await startSession(req, user);
        res.status(201).json({ user });
    });

    router.post('/auth/login', ...limit.login, async (req, res) => {
        const b = v.body(req, ['username', 'password']);
        const user = await users.authenticate(b.username, b.password);
        await startSession(req, user);
        res.json({ user });
    });

    router.post('/auth/logout', async (req, res) => {
        const cookie = req.session.cookie;
        const name = req.secure ? '__Host-ezchecklist' : 'ezchecklist';
        const sid = req.sessionID;
        await promisify(req.session.destroy).call(req.session);
        hub.closeSession(sid);
        res.clearCookie(name, { path: cookie.path, httpOnly: true, sameSite: 'lax', secure: req.secure });
        res.status(204).end();
    });

    router.patch('/auth/profile', requireUser, async (req, res) => {
        const displayName = v.displayName(v.body(req, ['displayName']).displayName);
        await users.setDisplayName(req.user.id, displayName);
        await hub.nameChanged(req.user.id);
        res.json({ user: { ...req.user, displayName } });
    });

    router.post('/auth/password', requireUser, limit.password, async (req, res) => {
        const b = v.body(req, ['currentPassword', 'newPassword']);
        try {
            await users.authenticate(req.user.username, b.currentPassword);
        } catch (err) {
            // Not a 401 for the client: the session itself is valid.
            if (err.code !== 'INVALID_CREDENTIALS') throw err;
            res.locals.authFailed = true;
            throw badRequest('WRONG_PASSWORD', 'Das aktuelle Passwort ist falsch.', { field: 'currentPassword' });
        }
        await users.setPassword(req.user.id, v.newPassword(b.newPassword, req.user.username, 'newPassword'));
        await store.destroyUser(req.user.id, req.sessionID);
        hub.closeUser(req.user.id, req.sessionID);
        res.status(204).end();
    });

    return router;
}

module.exports = { authRoutes, loadUser, requireUser, requireAdmin };

'use strict';

const express = require('express');
const v = require('../validation');
const { HttpError, notFound, unauthorized } = require('../errors');
const { requireList } = require('../services/access');

/** GET /api/events[?share=<token>] - Server-Sent Events */
function eventRoutes({ pool, hub, config }) {
    const router = express.Router();

    router.get('/', async (req, res) => {
        let share = null;
        if (req.query.share !== undefined) {
            if (!v.isToken(req.query.share)) throw notFound('LINK_INVALID', 'Dieser Freigabelink ist ungültig oder wurde deaktiviert.');
            const { list } = await requireList(pool, { token: req.query.share }, 'read');
            share = { listId: list.id, token: req.query.share };
        } else if (!req.user) {
            throw unauthorized();
        }
        if (hub.countByIp(req.ip) >= config.limits.streamsPerIp) {
            throw new HttpError(429, 'RATE_LIMITED', 'Zu viele offene Verbindungen.');
        }
        hub.connect(req, res, { userId: req.user?.id ?? null, isAdmin: req.user?.isAdmin ?? false, sessionId: req.user ? req.sessionID : null, share });
    });

    return router;
}

module.exports = { eventRoutes };

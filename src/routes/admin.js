'use strict';

const express = require('express');
const v = require('../validation');
const { requireAdmin } = require('./auth');

/** User administration. Lists are changed through /api/lists, where administrators have full access. */
function adminRoutes({ admin }) {
    const router = express.Router();
    router.use(requireAdmin);

    router.param('userId', (req, res, next, id) => {
        v.uuid(id, 'userId');
        next();
    });

    router.get('/users', async (req, res) => {
        res.json(await admin.listUsers(v.search(req.query.search), v.page(req.query.page)));
    });

    router.post('/users', async (req, res) => {
        const b = v.body(req, ['username']);
        res.status(201).json(await admin.createUser(req.user, v.username(b.username)));
    });

    router.patch('/users/:userId', async (req, res) => {
        const b = v.body(req, ['isAdmin', 'disabled']);
        const changes = {};
        if (b.isAdmin !== undefined) changes.isAdmin = v.boolean(b.isAdmin, 'isAdmin');
        if (b.disabled !== undefined) changes.disabled = v.boolean(b.disabled, 'disabled');
        await admin.updateUser(req.user, req.params.userId, changes);
        res.status(204).end();
    });

    router.post('/users/:userId/reset-password', async (req, res) => {
        res.json(await admin.resetPassword(req.user, req.params.userId));
    });

    router.delete('/users/:userId', async (req, res) => {
        await admin.deleteUser(req.user, req.params.userId);
        res.status(204).end();
    });

    router.get('/lists', async (req, res) => {
        res.json(await admin.listLists(v.search(req.query.search), v.page(req.query.page)));
    });

    return router;
}

module.exports = { adminRoutes };

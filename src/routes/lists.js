'use strict';

const express = require('express');
const v = require('../validation');
const { notFound } = require('../errors');
const { requireUser } = require('./auth');

const VISIBILITIES = ['private', 'shared', 'public'];
const ROLES = ['read', 'write'];

const unknownList = () => notFound('LIST_NOT_FOUND', 'Diese Liste gibt es nicht oder du hast keinen Zugriff darauf.');
const unknownLink = () => notFound('LINK_INVALID', 'Dieser Freigabelink ist ungültig oder wurde deaktiviert.');

/** Item routes, identical for members (/lists/:id) and share links (/shared/:token) */
function itemRoutes(items) {
    const router = express.Router();

    router.post('/', async (req, res) => {
        const b = v.body(req, ['id', 'name', 'quantity', 'done']);
        const { item, created } = await items.create(req.listRef, {
            id: v.uuid(b.id, 'id'),
            name: v.itemName(b.name),
            quantity: v.itemQuantity(b.quantity),
            done: b.done === undefined ? false : v.boolean(b.done, 'done'),
        });
        res.status(created ? 201 : 200).json({ item });
    });

    router.patch('/:itemId', async (req, res) => {
        const b = v.body(req, ['name', 'quantity', 'done', 'expected']);
        const changes = {};
        if (b.name !== undefined) changes.name = v.itemName(b.name);
        if (b.quantity !== undefined) changes.quantity = v.itemQuantity(b.quantity);
        if (b.done !== undefined) changes.done = v.boolean(b.done, 'done');

        const expected = {};
        if (b.expected !== undefined) {
            const e = v.body({ body: b.expected }, ['name', 'quantity']);
            if (e.name !== undefined) expected.name = v.itemName(e.name);
            if (e.quantity !== undefined) expected.quantity = v.itemQuantity(e.quantity);
        }
        res.json({ item: await items.update(req.listRef, v.uuid(req.params.itemId, 'id'), changes, expected) });
    });

    router.delete('/:itemId', async (req, res) => {
        await items.remove(req.listRef, v.uuid(req.params.itemId, 'id'));
        res.status(204).end();
    });

    return router;
}

function listRoutes({ lists, items, limit }) {
    const router = express.Router();
    router.use(requireUser);

    router.param('listId', (req, res, next, id) => {
        if (!v.isUuid(id)) return next(unknownList());
        req.listRef = { listId: id, userId: req.user.id };
        next();
    });

    router.get('/', async (req, res) => {
        res.json({ lists: await lists.overview(req.user.id) });
    });

    router.post('/', async (req, res) => {
        const b = v.body(req, ['name', 'description', 'visibility']);
        const list = await lists.create(req.user.id, {
            name: v.listName(b.name),
            description: v.listDescription(b.description),
            visibility: b.visibility === undefined ? 'private' : v.oneOf(b.visibility, VISIBILITIES, 'visibility'),
        });
        res.status(201).json({ list });
    });

    router.get('/:listId', async (req, res) => {
        res.json({ list: await lists.get(req.listRef) });
    });

    router.patch('/:listId', async (req, res) => {
        const b = v.body(req, ['name', 'description', 'visibility', 'removeMembers']);
        const changes = {};
        if (b.name !== undefined) changes.name = v.listName(b.name);
        if (b.description !== undefined) changes.description = v.listDescription(b.description);
        if (b.visibility !== undefined) changes.visibility = v.oneOf(b.visibility, VISIBILITIES, 'visibility');
        if (b.removeMembers !== undefined) changes.removeMembers = v.boolean(b.removeMembers, 'removeMembers');
        res.json({ list: await lists.update(req.user.id, req.params.listId, changes) });
    });

    router.delete('/:listId', async (req, res) => {
        await lists.remove(req.user.id, req.params.listId);
        res.status(204).end();
    });

    router.post('/:listId/share-link', async (req, res) => {
        res.json({ list: await lists.rotateLink(req.user.id, req.params.listId) });
    });

    router.get('/:listId/members', async (req, res) => {
        res.json({ members: await lists.members(req.user.id, req.params.listId) });
    });

    router.post('/:listId/members', limit.invite, async (req, res) => {
        const b = v.body(req, ['username', 'role']);
        const username = v.username(b.username);
        const role = v.oneOf(b.role, ROLES, 'role');
        res.status(201).json({ members: await lists.addMember(req.user.id, req.params.listId, username, role) });
    });

    router.patch('/:listId/members/:memberId', async (req, res) => {
        const b = v.body(req, ['role']);
        const memberId = v.uuid(req.params.memberId, 'memberId');
        res.json({ members: await lists.changeMember(req.user.id, req.params.listId, memberId, v.oneOf(b.role, ROLES, 'role')) });
    });

    router.delete('/:listId/members/:memberId', async (req, res) => {
        await lists.removeMember(req.user.id, req.params.listId, v.uuid(req.params.memberId, 'memberId'));
        res.status(204).end();
    });

    router.use('/:listId/items', itemRoutes(items));
    return router;
}

/** Public lists: the token in the URL is the only credential. */
function sharedRoutes({ lists, items }) {
    const router = express.Router();

    router.param('token', (req, res, next, token) => {
        if (!v.isToken(token)) return next(unknownLink());
        req.listRef = { token };
        next();
    });

    router.get('/:token', async (req, res) => {
        res.json({ list: await lists.get(req.listRef) });
    });

    router.use('/:token/items', itemRoutes(items));
    return router;
}

module.exports = { listRoutes, sharedRoutes };

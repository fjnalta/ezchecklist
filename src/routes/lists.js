'use strict';

const express = require('express');
const v = require('../validation');
const { notFound } = require('../errors');
const { MAX_GROUPS_PER_LIST } = require('../services/groups');
const { requireUser } = require('./auth');

const VISIBILITIES = ['private', 'shared', 'public'];
const ROLES = ['read', 'write'];

const unknownList = () => notFound('LIST_NOT_FOUND', 'Diese Liste gibt es nicht oder du hast keinen Zugriff darauf.');
const unknownLink = () => notFound('LINK_INVALID', 'Dieser Freigabelink ist ungültig oder wurde deaktiviert.');

const optionalGroup = (value) => (value === undefined || value === null ? null : v.uuid(value, 'groupId'));

/** Item routes, identical for members (/lists/:id) and share links (/shared/:token) */
function itemRoutes(items) {
    const router = express.Router();

    router.post('/', async (req, res) => {
        const b = v.body(req, ['id', 'name', 'quantity', 'done', 'groupId', 'position']);
        const { item, created, version } = await items.create(req.listRef, {
            id: v.uuid(b.id, 'id'),
            name: v.itemName(b.name),
            quantity: v.itemQuantity(b.quantity),
            done: b.done === undefined ? false : v.boolean(b.done, 'done'),
            groupId: optionalGroup(b.groupId),
            position: b.position === undefined ? undefined : v.position(b.position),
        });
        res.status(created ? 201 : 200).json({ item, version });
    });

    router.patch('/:itemId', async (req, res) => {
        const b = v.body(req, ['name', 'quantity', 'done', 'doneAt', 'resetAt', 'groupId', 'position', 'expected']);
        const changes = {};
        if (b.name !== undefined) changes.name = v.itemName(b.name);
        if (b.quantity !== undefined) changes.quantity = v.itemQuantity(b.quantity);
        if (b.done !== undefined) changes.done = v.boolean(b.done, 'done');
        if (b.groupId !== undefined) changes.groupId = optionalGroup(b.groupId);
        if (b.position !== undefined) changes.position = v.position(b.position);

        const timeField = b.done ? 'doneAt' : 'resetAt';
        const toggledAt = b[timeField] === undefined ? undefined : v.pastTime(b[timeField], timeField);

        const expected = {};
        if (b.expected !== undefined) {
            const e = v.body({ body: b.expected }, ['name', 'quantity']);
            if (e.name !== undefined) expected.name = v.itemName(e.name);
            if (e.quantity !== undefined) expected.quantity = v.itemQuantity(e.quantity);
        }
        res.json(await items.update(req.listRef, v.uuid(req.params.itemId, 'id'), changes, { expected, toggledAt }));
    });

    router.delete('/:itemId', async (req, res) => {
        res.json(await items.remove(req.listRef, v.uuid(req.params.itemId, 'id')));
    });

    return router;
}

/** Group routes, also identical for members and share links. All of them answer with the whole list. */
function groupRoutes(groups, lists) {
    const router = express.Router();
    const answer = async (req, res, status = 200) => res.status(status).json({ list: await lists.get(req.listRef) });

    router.post('/', async (req, res) => {
        await groups.create(req.listRef, v.groupName(v.body(req, ['name']).name));
        await answer(req, res, 201);
    });

    router.put('/order', async (req, res) => {
        await groups.reorder(req.listRef, v.uuids(v.body(req, ['ids']).ids, 'ids', MAX_GROUPS_PER_LIST));
        await answer(req, res);
    });

    router.patch('/:groupId', async (req, res) => {
        await groups.rename(req.listRef, v.uuid(req.params.groupId, 'groupId'), v.groupName(v.body(req, ['name']).name));
        await answer(req, res);
    });

    router.delete('/:groupId', async (req, res) => {
        await groups.remove(req.listRef, v.uuid(req.params.groupId, 'groupId'));
        await answer(req, res);
    });

    return router;
}

function listRoutes({ lists, items, groups, limit }) {
    const router = express.Router();
    router.use(requireUser);

    router.param('listId', (req, res, next, id) => {
        if (!v.isUuid(id)) return next(unknownList());
        req.listRef = { listId: id, userId: req.user.id, isAdmin: req.user.isAdmin };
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
        res.json({ list: await lists.update(req.listRef, changes) });
    });

    router.delete('/:listId', async (req, res) => {
        await lists.remove(req.listRef);
        res.status(204).end();
    });

    router.post('/:listId/share-link', async (req, res) => {
        res.json({ list: await lists.rotateLink(req.listRef) });
    });

    router.get('/:listId/members', async (req, res) => {
        res.json({ members: await lists.members(req.listRef) });
    });

    router.post('/:listId/members', limit.invite, async (req, res) => {
        const b = v.body(req, ['username', 'role']);
        const username = v.username(b.username);
        const role = v.oneOf(b.role, ROLES, 'role');
        res.status(201).json({ members: await lists.addMember(req.listRef, username, role) });
    });

    router.patch('/:listId/members/:memberId', async (req, res) => {
        const b = v.body(req, ['role']);
        const memberId = v.uuid(req.params.memberId, 'memberId');
        res.json({ members: await lists.changeMember(req.listRef, memberId, v.oneOf(b.role, ROLES, 'role')) });
    });

    router.delete('/:listId/members/:memberId', async (req, res) => {
        await lists.removeMember(req.listRef, v.uuid(req.params.memberId, 'memberId'));
        res.status(204).end();
    });

    router.use('/:listId/items', itemRoutes(items));
    router.use('/:listId/groups', groupRoutes(groups, lists));
    return router;
}

/** Public lists: the token in the URL is the only credential. */
function sharedRoutes({ lists, items, groups }) {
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
    router.use('/:token/groups', groupRoutes(groups, lists));
    return router;
}

module.exports = { listRoutes, sharedRoutes };

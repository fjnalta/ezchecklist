'use strict';

const { forbidden, notFound } = require('../errors');

const CAPABILITIES = {
    owner: { write: true, manage: true },
    admin: { write: true, manage: true },
    write: { write: true, manage: false },
    link: { write: true, manage: false },
    read: { write: false, manage: false },
};

const COLUMNS = `l.id, l.owner_id AS ownerId, u.display_name AS ownerName, l.name, l.description, l.visibility,
    l.share_token AS shareToken, l.version, l.created_at AS createdAt, l.updated_at AS updatedAt`;

/**
 * The only place that decides about access to a list.
 *
 * ref is { listId, userId, isAdmin } for signed-in users or { token } for share
 * links. Administrators may manage every list, but not through a share link.
 * need is 'read', 'write' or 'manage'. With lock=true the list row stays locked
 * until the end of the transaction: writes to the same list are serialized and
 * cannot race a concurrent permission change.
 */
async function requireList(conn, ref, need, { lock = false } = {}) {
    const byToken = ref.token !== undefined;
    const [rows] = await conn.execute(
        `SELECT ${COLUMNS} FROM lists l JOIN users u ON u.id = l.owner_id
         WHERE ${byToken ? "l.share_token = ? AND l.visibility = 'public'" : 'l.id = ?'}
         ${lock ? 'FOR UPDATE OF l' : ''}`,
        [byToken ? ref.token : ref.listId],
    );
    const list = rows[0];
    if (!list) {
        throw byToken
            ? notFound('LINK_INVALID', 'Dieser Freigabelink ist ungültig oder wurde deaktiviert.')
            : listNotFound();
    }

    let role = null;
    if (byToken) {
        role = 'link';
    } else if (ref.userId && list.ownerId === ref.userId) {
        role = 'owner';
    } else if (ref.isAdmin) {
        role = 'admin';
    } else if (ref.userId) {
        const [perms] = await conn.execute(
            `SELECT role FROM list_permissions WHERE list_id = ? AND user_id = ? ${lock ? 'FOR SHARE' : ''}`,
            [list.id, ref.userId],
        );
        role = perms[0]?.role ?? null;
    }
    // Without access we do not reveal that the list exists.
    if (!role) throw listNotFound();

    const can = CAPABILITIES[role];
    if (need === 'write' && !can.write) throw forbidden('Du darfst diese Liste nur ansehen.');
    if (need === 'manage' && !can.manage) throw forbidden('Das darf nur die Person, der die Liste gehört.');
    return { list, role, can };
}

const listNotFound = () => notFound('LIST_NOT_FOUND', 'Diese Liste gibt es nicht oder du hast keinen Zugriff darauf.');

module.exports = { requireList };

'use strict';

const { badRequest } = require('./errors');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/;
// Control characters and characters that manipulate the writing direction
const FORBIDDEN_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const FORBIDDEN_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

const length = (s) => [...s].length;

/** The JSON body must be an object and may only contain known fields. */
function body(req, allowed) {
    const b = req.body;
    if (b === null || typeof b !== 'object' || Array.isArray(b)) {
        throw badRequest('INVALID_BODY', 'Ungültige Anfrage.');
    }
    for (const key of Object.keys(b)) {
        if (!allowed.includes(key)) throw badRequest('INVALID_BODY', 'Die Anfrage enthält unbekannte Felder.');
    }
    return b;
}

function text(value, { field, label, max, multiline = false }) {
    if (typeof value !== 'string') throw badRequest('INVALID_INPUT', `${label} fehlt.`, { field });
    const cleaned = multiline ? value.replace(/\r\n?/g, '\n') : value.replace(/\s+/g, ' ');
    const s = cleaned.normalize('NFC').trim();
    if ((multiline ? FORBIDDEN_TEXT : FORBIDDEN_LINE).test(s)) {
        throw badRequest('INVALID_INPUT', `${label} enthält unzulässige Zeichen.`, { field });
    }
    if (length(s) > max) {
        throw badRequest('INVALID_INPUT', `${label} darf höchstens ${max} Zeichen lang sein.`, { field });
    }
    return s;
}

function requiredText(value, opts) {
    const s = text(value, opts);
    if (!s) throw badRequest('INVALID_INPUT', `${opts.label} darf nicht leer sein.`, { field: opts.field });
    return s;
}

function optionalText(value, opts) {
    if (value === undefined || value === null) return null;
    return text(value, opts) || null;
}

const listName = (v) => requiredText(v, { field: 'name', label: 'Der Name', max: 100 });
const listDescription = (v) => optionalText(v, { field: 'description', label: 'Die Beschreibung', max: 1000, multiline: true });
const groupName = (v) => requiredText(v, { field: 'name', label: 'Der Name', max: 60 });
const itemName = (v) => requiredText(v, { field: 'name', label: 'Die Bezeichnung', max: 200 });
const itemQuantity = (v) => optionalText(v, { field: 'quantity', label: 'Die Menge', max: 50 });

function username(value) {
    if (typeof value !== 'string' || !USERNAME.test(value.trim())) {
        throw badRequest(
            'INVALID_INPUT',
            'Der Benutzername muss 3 bis 32 Zeichen lang sein, mit einem Buchstaben oder einer Ziffer beginnen und darf nur Buchstaben (ohne Umlaute), Ziffern, Punkt, Binde- und Unterstrich enthalten.',
            { field: 'username' },
        );
    }
    return value.trim();
}

/** Shown to other people, so it must contain something visible. */
function displayName(value) {
    const s = requiredText(value, { field: 'displayName', label: 'Der Anzeigename', max: 50 });
    if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(s)) {
        throw badRequest('INVALID_INPUT', 'Der Anzeigename braucht mindestens ein sichtbares Zeichen.', { field: 'displayName' });
    }
    return s;
}

function newPassword(value, user, field = 'password') {
    if (typeof value !== 'string' || length(value) < 10) {
        throw badRequest('INVALID_INPUT', 'Das Passwort muss mindestens 10 Zeichen lang sein.', { field });
    }
    if (length(value) > 128) {
        throw badRequest('INVALID_INPUT', 'Das Passwort darf höchstens 128 Zeichen lang sein.', { field });
    }
    if (user && value.toLowerCase() === user.toLowerCase()) {
        throw badRequest('INVALID_INPUT', 'Das Passwort darf nicht der Benutzername sein.', { field });
    }
    if (new Set(value).size < 4) {
        throw badRequest('INVALID_INPUT', 'Das Passwort ist zu einfach. Verwende mehr unterschiedliche Zeichen.', { field });
    }
    return value;
}

function oneOf(value, options, field) {
    if (!options.includes(value)) throw badRequest('INVALID_INPUT', 'Ungültige Auswahl.', { field });
    return value;
}

function boolean(value, field) {
    if (typeof value !== 'boolean') throw badRequest('INVALID_INPUT', 'Ungültiger Wert.', { field });
    return value;
}

function uuid(value, field) {
    if (typeof value !== 'string' || !UUID.test(value)) {
        throw badRequest('INVALID_INPUT', 'Ungültige ID.', { field });
    }
    return value;
}

/** Items are sorted by this number. Clients choose one between the two neighbours. */
function position(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e15) {
        throw badRequest('INVALID_INPUT', 'Ungültige Position.', { field: 'position' });
    }
    return value;
}

/** Time at which something happened on the device, as ISO 8601 in UTC. A clock that is fast must not lead into the future. */
function pastTime(value, field) {
    const time = typeof value === 'string' && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(value) ? new Date(value) : null;
    if (!time || Number.isNaN(time.getTime())) throw badRequest('INVALID_INPUT', 'Ungültiger Zeitpunkt.', { field });
    return new Date(Math.min(time, Date.now()));
}

function uuids(value, field, max) {
    if (!Array.isArray(value) || value.length > max) throw badRequest('INVALID_INPUT', 'Ungültige Auswahl.', { field });
    return value.map((id) => uuid(id, field));
}

/** Optional search text and page number from the query string */
function search(value) {
    return text(value ?? '', { field: 'search', label: 'Die Suche', max: 100 });
}

function page(value) {
    const n = Number(value ?? 1);
    if (!Number.isInteger(n) || n < 1 || n > 100000) throw badRequest('INVALID_INPUT', 'Ungültige Seite.', { field: 'page' });
    return n;
}

const isUuid = (v) => typeof v === 'string' && UUID.test(v);
const isToken = (v) => typeof v === 'string' && TOKEN.test(v);

module.exports = {
    body, listName, listDescription, groupName, itemName, itemQuantity, username, displayName, newPassword, oneOf, boolean, uuid, uuids, position, pastTime, search, page, isUuid, isToken,
};

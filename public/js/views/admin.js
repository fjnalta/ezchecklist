import { api } from '../api.js';
import { h, icon, replace } from '../dom.js';
import { state } from '../store.js';
import { confirmDialog, countText, field, form, fullName, kind, loading, openDialog, toast } from '../ui.js';

const date = (value) => new Date(value).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Administration: all accounts and all lists. Needs a connection, nothing is kept offline. */
export function adminView({ tab }) {
    const users = tab === 'users';
    const results = h('div', {}, loading());
    const search = h('input', {
        type: 'search', 'aria-label': 'Suchen', placeholder: users ? 'Name suchen' : 'Liste oder Name suchen', maxlength: 100, autocomplete: 'off', autocapitalize: 'none',
        oninput: () => { clearTimeout(timer); timer = setTimeout(load, 250); },
    });
    let timer;
    let request = 0;

    async function load() {
        const current = ++request;
        const rows = h('ul', { class: 'card rows' });
        const more = h('div', { class: 'more' });
        const summary = h('p', { class: 'soft small' });
        let page = 0;

        async function next() {
            page++;
            const data = await api('GET', `/api/admin/${tab}?page=${page}&search=${encodeURIComponent(search.value)}`);
            if (current !== request) return; // the search text has changed
            rows.append(...(users ? data.users.map((u) => userRow(u, load)) : data.lists.map(listRow)));
            summary.textContent = users ? plural(data.total, 'Konto', 'Konten') : plural(data.total, 'Liste', 'Listen');
            replace(more, page * data.pageSize < data.total && h('button', {
                type: 'button', class: 'button',
                onclick: () => next().catch((err) => { page--; toast(err.message); }),
            }, 'Mehr anzeigen'));
            if (page === 1) replace(results, summary, data.total ? rows : h('p', { class: 'card empty' }, 'Nichts gefunden.'), more);
        }
        try {
            await next();
        } catch (err) {
            if (current !== request) return;
            replace(results, h('div', { class: 'card empty' }, h('h2', {}, 'Konnte nicht geladen werden'), h('p', {}, err.message),
                h('button', { type: 'button', class: 'button', onclick: load }, 'Erneut versuchen')));
        }
    }
    load();

    const el = h('div', { class: 'narrow' },
        h('div', { class: 'page-head' }, h('h1', {}, 'Verwaltung'),
            users && h('button', { type: 'button', class: 'button primary', onclick: () => createUser(load) }, icon('plus'), 'Neues Konto')),
        h('nav', { class: 'tabs', 'aria-label': 'Verwaltung' },
            h('a', { href: '/admin', 'aria-current': users ? 'page' : null }, 'Benutzer'),
            h('a', { href: '/admin/lists', 'aria-current': users ? null : 'page' }, 'Listen')),
        h('div', { class: 'search' }, icon('search'), search),
        results);
    return { el, title: 'Verwaltung', destroy: () => { request++; clearTimeout(timer); } };
}

const listRow = (list) => h('li', {}, h('a', { class: 'row-main', href: `/lists/${list.id}` },
    h('b', {}, list.name),
    h('span', { class: 'soft small' }, `${fullName(list.owner, list.ownerUsername)} · ${countText(list)} · geändert am ${date(list.updatedAt)}`)),
kind({ visibility: list.visibility, role: 'owner' }));

function userRow(user, reload) {
    const self = user.id === state.user.id;
    return h('li', {},
        h('div', { class: 'row-main' },
            h('b', {}, user.username, self && ' (du)'),
            h('span', { class: 'soft small' }, `${user.displayName === user.username ? '' : `${user.displayName} · `}${plural(user.lists, 'Liste', 'Listen')} · seit ${date(user.createdAt)}`)),
        user.isAdmin && h('span', { class: 'tag' }, 'Admin'),
        user.disabled && h('span', { class: 'tag danger' }, 'Gesperrt'),
        !self && h('button', { type: 'button', class: 'icon-button', 'aria-label': `${user.username} verwalten`, onclick: () => manageUser(user, reload) }, icon('edit')));
}

/** Passwords are shown exactly once, the server only knows their hash. */
function showPassword(username, password) {
    return openDialog('Neues Passwort', (close) => {
        const input = h('input', { type: 'text', readonly: true, value: password, 'aria-label': 'Passwort', class: 'mono', onclick: () => input.select() });
        return [
            h('p', {}, 'Gib dieses Passwort an ', h('b', {}, username), ' weiter. Es wird nur jetzt angezeigt und sollte nach der Anmeldung unter „Einstellungen“ geändert werden.'),
            input,
            h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'button primary', onclick: () => close() }, 'Fertig')),
        ];
    });
}

async function createUser(reload) {
    const created = await openDialog('Neues Konto', (close) => form({
        async onsubmit({ username }) { close(await api('POST', '/api/admin/users', { username })); },
    },
    field('Benutzername', h('input', { name: 'username', type: 'text', maxlength: 32, autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', required: true, 'data-autofocus': true }),
        'Das Passwort wird zufällig erzeugt und danach angezeigt.'),
    h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'button', onclick: () => close() }, 'Abbrechen'),
        h('button', { type: 'submit', class: 'button primary' }, 'Konto anlegen'))));
    if (!created) return;
    reload();
    showPassword(created.user.username, created.password);
}

async function manageUser(user, reload) {
    const path = `/api/admin/users/${user.id}`;
    const option = (close, value, symbol, title, text, danger) => h('button', { type: 'button', class: `option${danger ? ' danger' : ''}`, onclick: () => close(value) },
        icon(symbol), h('span', {}, h('b', {}, title), h('span', { class: 'soft small' }, text)));

    const choice = await openDialog(user.username, (close) => h('div', { class: 'options' },
        option(close, 'password', 'refresh', 'Passwort zurücksetzen', 'Erzeugt ein neues Passwort und meldet alle Geräte ab.'),
        user.isAdmin
            ? option(close, 'admin', 'shield', 'Admin-Rechte entziehen', 'Das Konto kann dann nur noch eigene Listen verwalten.')
            : option(close, 'admin', 'shield', 'Zum Admin machen', 'Gibt Zugriff auf alle Konten und alle Listen, auch private.'),
        user.disabled
            ? option(close, 'lock', 'lock', 'Entsperren', 'Die Anmeldung ist dann wieder möglich.')
            : option(close, 'lock', 'lock', 'Sperren', 'Meldet alle Geräte ab und verhindert die Anmeldung. Listen bleiben erhalten.'),
        option(close, 'delete', 'trash', 'Konto löschen', 'Löscht das Konto und alle eigenen Listen.', true)));

    try {
        if (choice === 'password') {
            if (!(await confirmDialog('Passwort zurücksetzen?', `Das bisherige Passwort von „${user.username}“ gilt dann nicht mehr.`, 'Zurücksetzen'))) return;
            showPassword(user.username, (await api('POST', `${path}/reset-password`)).password);
        } else if (choice === 'admin') {
            if (!user.isAdmin && !(await confirmDialog('Zum Admin machen?', `„${user.username}“ kann dann alle Konten und alle Listen sehen, ändern und löschen.`, 'Zum Admin machen'))) return;
            await api('PATCH', path, { isAdmin: !user.isAdmin });
            toast(user.isAdmin ? `${user.username} ist kein Admin mehr` : `${user.username} ist jetzt Admin`);
        } else if (choice === 'lock') {
            await api('PATCH', path, { disabled: !user.disabled });
            toast(user.disabled ? `${user.username} wurde entsperrt` : `${user.username} wurde gesperrt`);
        } else if (choice === 'delete') {
            const lists = user.lists ? ` ${plural(user.lists, 'Liste wird', 'Listen werden')} mitgelöscht, auch für alle, mit denen sie geteilt sind.` : '';
            if (!(await confirmDialog('Konto löschen?', `„${user.username}“ wird endgültig gelöscht.${lists}`, 'Konto löschen'))) return;
            await api('DELETE', path);
            toast(`${user.username} wurde gelöscht`);
        } else {
            return;
        }
        reload();
    } catch (err) {
        toast(err.message);
        reload();
    }
}

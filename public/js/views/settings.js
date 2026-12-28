import { api, ApiError } from '../api.js';
import { h, icon } from '../dom.js';
import { logout, ownOps, state } from '../store.js';
import { confirmDialog, field, form, toast } from '../ui.js';
import { installHint } from './install.js';

export function settingsView({ navigate }) {
    async function signOut(event) {
        const waiting = ownOps().length;
        if (waiting && !(await confirmDialog('Trotzdem abmelden?',
            `${waiting === 1 ? 'Eine Änderung ist' : `${waiting} Änderungen sind`} noch nicht gespeichert und ${waiting === 1 ? 'geht' : 'gehen'} beim Abmelden verloren.`,
            'Abmelden und verwerfen'))) return;
        const button = event.target.closest('button');
        button.disabled = true;
        try {
            await logout();
            navigate('/', { replace: true });
        } catch (err) {
            toast(err instanceof ApiError && err.unreachable ? 'Zum Abmelden brauchst du eine Verbindung.' : err.message);
            button.disabled = false;
        }
    }

    const passwords = form({
        async onsubmit({ currentPassword, newPassword }) {
            await api('POST', '/api/auth/password', { currentPassword, newPassword });
            passwords.reset();
            toast('Passwort geändert. Andere Geräte wurden abgemeldet.');
        },
    },
    // Lets password managers assign the new password to the right account
    h('input', { type: 'text', name: 'username', autocomplete: 'username', value: state.user.username, class: 'visually-hidden', tabindex: '-1', 'aria-hidden': 'true', readonly: true }),
    field('Aktuelles Passwort', h('input', { name: 'currentPassword', type: 'password', autocomplete: 'current-password', required: true })),
    field('Neues Passwort', h('input', { name: 'newPassword', type: 'password', autocomplete: 'new-password', required: true, maxlength: 128 }), 'Mindestens 10 Zeichen.'),
    h('div', {}, h('button', { type: 'submit', class: 'button primary' }, 'Passwort ändern')));

    const hint = installHint();
    const el = h('div', { class: 'form-page' },
        h('div', { class: 'page-head' }, h('h1', {}, 'Einstellungen')),
        h('div', { class: 'stack' },
            h('section', { class: 'card padded stack' },
                h('p', {}, 'Angemeldet als ', h('b', {}, state.user.username)),
                h('div', {}, h('button', { type: 'button', class: 'button', onclick: signOut }, icon('leave'), 'Abmelden'))),
            hint,
            h('section', { class: 'card padded stack' }, h('h2', {}, 'Passwort ändern'), passwords)));
    return { el, title: 'Einstellungen' };
}

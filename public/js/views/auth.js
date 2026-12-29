import { api, ApiError } from '../api.js';
import { h, icon, replace } from '../dom.js';
import { authenticate, state } from '../store.js';
import { field, form } from '../ui.js';

const username = () => h('input', {
    name: 'username', type: 'text', autocomplete: 'username', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', required: true, maxlength: 32,
});

export function loginView({ navigate, next }) {
    const el = h('div', { class: 'form-page stack' },
        h('h1', {}, 'Anmelden'),
        form({
            async onsubmit({ username: name, password }) {
                await authenticate('login', { username: name, password });
                navigate(next, { replace: true });
            },
        },
        field('Benutzername', username()),
        field('Passwort', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
        h('button', { type: 'submit', class: 'button primary wide' }, 'Anmelden')),
        state.registrationEnabled && h('p', { class: 'soft' }, 'Noch kein Konto? ', h('a', { href: withNext('/register', next) }, 'Registrieren')));
    return { el, title: 'Anmelden' };
}

export function registerView({ navigate, next }) {
    if (!state.registrationEnabled) {
        return {
            title: 'Registrieren',
            el: h('div', { class: 'form-page empty' }, h('h2', {}, 'Registrierung geschlossen'),
                h('p', {}, 'Auf diesem Server können gerade keine neuen Konten angelegt werden.'),
                h('a', { class: 'button', href: '/login' }, 'Zur Anmeldung')),
        };
    }
    const captcha = captchaField();
    const el = h('div', { class: 'form-page stack' },
        h('h1', {}, 'Konto anlegen'),
        form({
            async onsubmit({ username: name, displayName, password, captchaAnswer }) {
                try {
                    await authenticate('register', { username: name, displayName, password, captchaId: captcha.id(), captchaAnswer });
                } catch (err) {
                    if (err.code === 'CAPTCHA_EXPIRED') captcha.load();
                    throw err;
                }
                navigate(next, { replace: true });
            },
        },
        field('Benutzername', username(), 'Damit meldest du dich an, und andere können dich damit zu Listen einladen.'),
        field('Anzeigename (optional)', h('input', { name: 'displayName', type: 'text', autocomplete: 'nickname', maxlength: 50 }), 'So sehen dich andere in den Listen. Ohne Angabe ist es der Benutzername.'),
        field('Passwort', h('input', { name: 'password', type: 'password', autocomplete: 'new-password', required: true, maxlength: 128 }), 'Mindestens 10 Zeichen.'),
        captcha.el,
        h('button', { type: 'submit', class: 'button primary wide' }, 'Konto anlegen')),
        h('p', { class: 'soft' }, 'Schon registriert? ', h('a', { href: withNext('/login', next) }, 'Anmelden')));
    return { el, title: 'Konto anlegen' };
}

const withNext = (path, next) => (next && next !== '/' ? `${path}?next=${encodeURIComponent(next)}` : path);

function captchaField() {
    let id = null;
    let request = 0;
    const picture = h('div', { class: 'captcha-wait' });
    const reload = h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Neues Bild laden', onclick: () => load() }, icon('refresh'));
    const input = h('input', { name: 'captchaAnswer', type: 'text', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', required: true, maxlength: 10 });
    const problem = h('p', { class: 'error', role: 'alert', hidden: true });

    async function load() {
        const current = ++request;
        id = null;
        input.value = '';
        problem.hidden = true;
        try {
            const captcha = await api('GET', '/api/captcha');
            if (current !== request) return; // a newer image has been requested
            id = captcha.id;
            replace(picture, h('img', { src: `data:image/svg+xml,${encodeURIComponent(captcha.svg)}`, alt: 'Bild mit fünf Zeichen zum Abtippen', width: 200, height: 70 }));
        } catch (err) {
            if (current !== request) return;
            replace(problem, `${err.message} Lade das Bild bitte neu.`);
            problem.hidden = false;
        }
    }
    load();
    return {
        load,
        id() {
            if (!id) throw new ApiError('Das Bild ist noch nicht geladen.', { details: { field: 'captchaAnswer' } });
            return id;
        },
        el: h('div', { class: 'stack' },
            h('div', { class: 'captcha' }, picture, reload), problem,
            field('Zeichen aus dem Bild', input, 'Groß- und Kleinschreibung ist egal.')),
    };
}

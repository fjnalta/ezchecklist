import { api } from '../api.js';
import { h, icon, replace } from '../dom.js';
import { refreshOverview, state } from '../store.js';
import { countText, field, form, kind, loading, openDialog, progressBar } from '../ui.js';
import { installHint } from './install.js';

export function overviewView({ navigate }) {
    const content = h('div');
    const create = () => createList(navigate);
    const el = h('div', {},
        h('div', { class: 'page-head' }, h('h1', {}, 'Meine Listen'),
            h('button', { type: 'button', class: 'button primary', onclick: create }, icon('plus'), 'Neue Liste')),
        installHint({ dismissible: true }),
        content);

    let shown;
    function update() {
        const { overview, overviewError } = state;
        // Rebuilding would take the focus away from a card, so only do it when something changed.
        const signature = JSON.stringify([overview, Boolean(overviewError)]);
        if (signature === shown) return;
        shown = signature;
        if (!overview) {
            replace(content, overviewError
                ? h('div', { class: 'card empty' }, h('h2', {}, 'Listen konnten nicht geladen werden'), h('p', {}, overviewError.message),
                    h('button', { type: 'button', class: 'button', onclick: refreshOverview }, 'Erneut versuchen'))
                : loading());
            return;
        }
        const own = overview.lists.filter((l) => l.role === 'owner');
        const foreign = overview.lists.filter((l) => l.role !== 'owner');
        replace(content,
            own.length ? grid(own) : h('div', { class: 'card empty' }, h('h2', {}, 'Noch keine eigene Liste'),
                h('p', {}, 'Leg los mit dem nächsten Einkauf oder der Packliste für den Urlaub.'),
                h('button', { type: 'button', class: 'button', onclick: create }, 'Erste Liste anlegen')),
            foreign.length > 0 && h('section', { class: 'section' }, h('h2', {}, 'Mit mir geteilt'), grid(foreign)));
    }
    refreshOverview();
    return { el, title: 'Meine Listen', update };
}

const grid = (lists) => h('ul', { class: 'list-grid' }, lists.map((list) => h('li', {},
    h('a', { class: 'card list-card', href: `/lists/${list.id}` },
        h('h3', {}, list.name),
        list.description && h('p', { class: 'description small' }, list.description),
        h('div', { class: 'foot' }, progressBar(list),
            h('div', { class: 'row small soft' }, h('span', {}, countText(list)), kind(list)))))));

export const KIND_CHOICES = [
    ['private', 'lock', 'Privat', 'Nur du hast Zugriff.'],
    ['shared', 'people', 'Geteilt', 'Du lädst andere über ihren Benutzernamen ein.'],
    ['public', 'globe', 'Öffentlich', 'Wer den Link kennt, kann mitlesen und Einträge bearbeiten, auch ohne Konto.'],
];

export const kindChoice = (selected, attrs = {}) => h('fieldset', {},
    h('legend', { class: 'legend visually-hidden' }, 'Wer hat Zugriff?'),
    KIND_CHOICES.map(([value, symbol, label, text]) => h('label', { class: 'choice' },
        h('input', { type: 'radio', name: 'visibility', value, checked: value === selected, ...attrs }),
        h('span', {}, h('b', {}, icon(symbol), label), h('span', { class: 'soft small' }, text)))));

async function createList(navigate) {
    const list = await openDialog('Neue Liste', (close) => form({
        async onsubmit({ name, description, visibility }) {
            close((await api('POST', '/api/lists', { name, description, visibility })).list);
        },
    },
    field('Name', h('input', { name: 'name', type: 'text', maxlength: 100, required: true, autocomplete: 'off', 'data-autofocus': true })),
    field('Beschreibung (optional)', h('textarea', { name: 'description', maxlength: 1000, rows: 2 })),
    kindChoice('private'),
    h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'button', onclick: () => close() }, 'Abbrechen'),
        h('button', { type: 'submit', class: 'button primary' }, 'Liste anlegen'))));
    if (list) navigate(`/lists/${list.id}${list.visibility === 'private' ? '' : '?share'}`);
}

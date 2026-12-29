import { api } from '../api.js';
import { h, icon, replace } from '../dom.js';
import { setOpenList, state } from '../store.js';
import { confirmDialog, field, form, fullName, openDialog, toast } from '../ui.js';
import { kindChoice } from './overview.js';

const ROLES = [['write', 'Bearbeiten'], ['read', 'Nur ansehen']];
const roleSelect = (selected, attrs) => h('select', attrs, ROLES.map(([value, label]) => h('option', { value, selected: value === selected }, label)));

/** Visibility, share link and members of the currently opened list */
export function shareDialog() {
    const { id } = state.open.server;
    const base = `/api/lists/${id}`;
    const list = () => state.open?.server;

    const choice = h('div');
    const link = h('div', { class: 'stack' });
    const members = h('div');

    async function guarded(action) {
        try {
            await action();
        } catch (err) {
            toast(err.message);
        }
        render();
    }

    async function setVisibility(visibility) {
        await guarded(async () => {
            try {
                setOpenList((await api('PATCH', base, { visibility })).list);
            } catch (err) {
                if (err.code !== 'HAS_MEMBERS') throw err;
                if (!(await confirmDialog('Auf „Privat“ umstellen?', err.message, 'Umstellen'))) return;
                setOpenList((await api('PATCH', base, { visibility, removeMembers: true })).list);
            }
            await loadMembers();
        });
    }

    async function loadMembers(result) {
        const { members: entries } = result ?? await api('GET', `${base}/members`);
        replace(members, entries.length
            ? h('ul', {}, entries.map((m) => h('li', { class: 'member' }, h('span', {}, m.displayName, m.displayName !== m.username && h('span', { class: 'soft small' }, m.username)),
                roleSelect(m.role, {
                    'aria-label': `Berechtigung von ${fullName(m.displayName, m.username)}`,
                    onchange: (e) => guarded(async () => {
                        try {
                            await loadMembers(await api('PATCH', `${base}/members/${m.id}`, { role: e.target.value }));
                        } catch (err) {
                            e.target.value = m.role;
                            throw err;
                        }
                    }),
                }),
                h('button', {
                    type: 'button', class: 'icon-button', 'aria-label': `${fullName(m.displayName, m.username)} entfernen`,
                    onclick: () => guarded(async () => { await api('DELETE', `${base}/members/${m.id}`); await loadMembers(); }),
                }, icon('close')))))
            : h('p', { class: 'soft small' }, 'Noch niemand eingeladen.'));
    }

    function render() {
        const current = list();
        if (!current) return;
        const selected = choice.querySelector('input:checked')?.value;
        if (selected !== current.visibility) {
            replace(choice, kindChoice(current.visibility, { onchange: (e) => setVisibility(e.target.value) }));
        }
        link.hidden = current.visibility !== 'public';
        const url = `${location.origin}/s/${current.shareToken}`;
        const input = h('input', { type: 'text', readonly: true, value: url, 'aria-label': 'Freigabelink', onclick: () => input.select() });
        replace(link,
            h('h3', {}, 'Freigabelink'),
            h('div', { class: 'copy-row' }, input,
                navigator.share
                    ? h('button', { type: 'button', class: 'button', onclick: () => navigator.share({ title: current.name, url }).catch(() => {}) }, icon('share'), 'Senden')
                    : h('button', { type: 'button', class: 'button', onclick: () => copy(input) }, icon('copy'), 'Kopieren')),
            h('div', {}, h('button', { type: 'button', class: 'button plain compact', onclick: renew }, icon('refresh'), 'Neuen Link erzeugen')));
    }

    async function renew() {
        if (!(await confirmDialog('Neuen Link erzeugen?', 'Der bisherige Link funktioniert dann nicht mehr.', 'Neuen Link erzeugen'))) return;
        guarded(async () => {
            setOpenList((await api('POST', `${base}/share-link`)).list);
            toast('Neuer Link erzeugt');
        });
    }

    const invite = form({
        async onsubmit({ username, role }) {
            const result = await api('POST', `${base}/members`, { username, role });
            await loadMembers(result);
            // The first invitation turns a private list into a shared one.
            if (list()?.visibility === 'private') setOpenList((await api('GET', base)).list);
            invite.reset();
            render();
            const added = result.members.find((m) => m.username.toLowerCase() === username.trim().toLowerCase());
            toast(`${added?.displayName ?? username.trim()} hat jetzt Zugriff`);
        },
    },
    field('Person einladen', h('div', { class: 'invite-row' },
        h('input', { name: 'username', type: 'text', placeholder: 'Benutzername', 'aria-label': 'Benutzername', autocapitalize: 'none', autocorrect: 'off', autocomplete: 'off', spellcheck: 'false', maxlength: 32 }),
        roleSelect('write', { name: 'role', 'aria-label': 'Berechtigung' }),
        h('button', { type: 'submit', class: 'button' }, 'Einladen'))));

    render();
    replace(members, h('p', { class: 'soft small' }, 'Wird geladen …'));
    loadMembers().catch((err) => replace(members, h('p', { class: 'form-error' }, err.message)));
    return openDialog('Liste teilen', () => [choice, link, invite, h('section', { class: 'stack' }, h('h3', {}, 'Personen mit Zugriff'), members)]);
}

async function copy(input) {
    input.select();
    try {
        // The clipboard API requires HTTPS, execCommand also works on http:// in the LAN.
        if (navigator.clipboard) await navigator.clipboard.writeText(input.value);
        else if (!document.execCommand('copy')) throw new Error('copy');
        toast('Link kopiert');
    } catch {
        toast('Bitte kopiere den markierten Link von Hand.');
    }
}

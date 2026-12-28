import { api } from '../api.js';
import { h, icon, replace, uuid } from '../dom.js';
import { diffItem, progress } from '../ops.js';
import { closeList, enqueue, openList, refreshOpenList, setOpenList, state, visibleItems } from '../store.js';
import { canManage, confirmDialog, countText, field, form, kind, loading, openDialog, progressBar, reconcile, toast } from '../ui.js';
import { itemRow } from './item-row.js';
import { shareDialog } from './share.js';

/** ref: { id } for members or { token } for visitors with a share link */
export function listView({ navigate, ref, openShare }) {
    const el = h('div', { class: 'narrow' }, loading());
    let ui = null;
    let showShare = openShare;

    // Administrators come from the administration, everybody else from their own lists.
    const home = () => (state.open?.server?.role === 'admin' ? '/admin/lists' : '/');
    const target = () => (ref.token ? { token: ref.token, listId: null } : { listId: ref.id });
    const writable = () => state.open?.server && state.open.server.role !== 'read';
    const change = (item, op) => enqueue({ ...target(), itemId: item.id, label: item.name, ...op });

    function build() {
        const rows = new WeakMap();
        const readonly = !writable();
        const title = h('h1');
        const description = h('p', { class: 'list-description' });
        const actions = h('div', { class: 'list-title-actions' });
        const bar = h('div');
        const count = h('span');
        const kindSlot = h('span');
        const open = h('ul', { class: 'card items', 'aria-label': 'Offene Einträge' });
        const done = h('ul', { class: 'card items', 'aria-label': 'Erledigte Einträge' });
        const doneTitle = h('h2');
        const doneSection = h('section', {},
            h('div', { class: 'done-head' }, doneTitle,
                !readonly && h('button', { type: 'button', class: 'button plain danger compact', onclick: clearDone }, 'Alle löschen')),
            done);
        const empty = h('div', { class: 'empty' });

        const create = () => {
            let current;
            const row = itemRow({
                readonly,
                onToggle: (value) => change(current, { type: 'update', changes: { done: value } }),
                onEdit: () => editItem(current),
            });
            rows.set(row.el, (item) => { current = item; row.update(item); });
            return row.el;
        };
        const update = (rowEl, item) => rows.get(rowEl)(item);

        replace(el,
            h('div', { class: 'list-head' },
                h('div', { class: 'list-title' },
                    state.user && h('a', { class: 'icon-button', href: home(), 'aria-label': 'Zurück zur Übersicht' }, icon('back')),
                    title, actions),
                state.open.server.role === 'admin' && h('p', { class: 'admin-note' }, icon('shield'), `Du bearbeitest als Admin die Liste von ${state.open.server.owner}.`),
                description, bar,
                h('div', { class: 'list-meta' }, count, kindSlot)),
            !readonly && addForm(),
            open, empty, doneSection);

        ui = {
            role: state.open.server.role,
            update() {
                const list = state.open.server;
                const items = visibleItems();
                const openItems = items.filter((i) => !i.done);
                const doneItems = items.filter((i) => i.done);
                title.textContent = list.name;
                description.textContent = list.description ?? '';
                description.hidden = !list.description;
                replace(actions, listActions(list));
                replace(bar, progressBar(progress(items)));
                count.textContent = countText(progress(items));
                replace(kindSlot, kind(list));
                reconcile(open, openItems, create, update);
                reconcile(done, doneItems, create, update);
                doneSection.hidden = !doneItems.length;
                doneTitle.textContent = `Erledigt (${doneItems.length})`;
                empty.hidden = openItems.length > 0;
                replace(empty, items.length
                    ? h('p', {}, 'Alles erledigt. Zeit zum Abhängen.')
                    : h('p', {}, readonly ? 'Diese Liste ist noch leer.' : 'Noch leer. Tippe oben ein, was auf die Liste soll.'));
                document.title = `${list.name} – ezChecklist`;
            },
        };
    }

    let actionsFor;
    let actionNodes;
    function listActions(list) {
        // Reuse the buttons, otherwise they would lose the focus with every update.
        if (actionsFor === list.role) return actionNodes;
        actionsFor = list.role;
        actionNodes = [];
        if (canManage(list)) {
            actionNodes = [
                h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Liste teilen', onclick: () => shareDialog() }, icon('share')),
                h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Liste bearbeiten', onclick: editList }, icon('edit')),
            ];
        } else if (list.role !== 'link') {
            actionNodes = [h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Liste verlassen', onclick: leaveList }, icon('leave'))];
        }
        return actionNodes;
    }

    function addForm() {
        const name = h('input', { type: 'text', 'aria-label': 'Neuer Eintrag', placeholder: 'Neuer Eintrag', maxlength: 200, autocomplete: 'off', enterkeyhint: 'done' });
        const quantity = h('input', { type: 'text', 'aria-label': 'Menge (optional)', placeholder: 'Menge', maxlength: 50, autocomplete: 'off', enterkeyhint: 'done' });
        return h('form', {
            class: 'add-form',
            onsubmit: (event) => {
                event.preventDefault();
                const value = clean(name.value);
                name.focus();
                if (!value) return;
                change({ id: uuid(), name: value }, { type: 'create', changes: { name: value, quantity: clean(quantity.value) || null } });
                name.value = '';
                quantity.value = '';
            },
        }, name, quantity, h('button', { type: 'submit', class: 'button primary', 'aria-label': 'Hinzufügen' }, icon('plus')));
    }

    async function editItem(item) {
        const result = await openDialog('Eintrag bearbeiten', (close) => {
            const name = h('input', { name: 'name', type: 'text', maxlength: 200, value: item.name, autocomplete: 'off', required: true });
            const quantity = h('input', { name: 'quantity', type: 'text', maxlength: 50, value: item.quantity ?? '', autocomplete: 'off' });
            return form({
                async onsubmit() {
                    if (!clean(name.value)) { name.setAttribute('aria-invalid', 'true'); name.focus(); return; }
                    close({ name: clean(name.value), quantity: clean(quantity.value) || null });
                },
            },
            field('Bezeichnung', name), field('Menge (optional)', quantity),
            h('div', { class: 'dialog-actions' },
                h('button', { type: 'button', class: 'button danger push', onclick: () => close('delete') }, icon('trash'), 'Löschen'),
                h('button', { type: 'button', class: 'button', onclick: () => close() }, 'Abbrechen'),
                h('button', { type: 'submit', class: 'button primary' }, 'Speichern')));
        });
        if (result === 'delete') {
            await change(item, { type: 'delete' });
            toast(`„${item.name}“ gelöscht`, { action: 'Rückgängig', onAction: () => restore([item]) });
        } else if (result) {
            const diff = diffItem(item, result);
            if (diff) change({ ...item, name: result.name }, { type: 'update', ...diff });
        }
    }

    async function restore(items) {
        for (const { name, quantity, done } of items) await change({ id: uuid(), name }, { type: 'create', changes: { name, quantity, done } });
    }

    async function clearDone() {
        const items = visibleItems().filter((i) => i.done);
        for (const item of items) await change(item, { type: 'delete' });
        toast(items.length === 1 ? 'Ein Eintrag gelöscht' : `${items.length} Einträge gelöscht`, { action: 'Rückgängig', onAction: () => restore(items) });
    }

    async function editList() {
        const list = state.open.server;
        const result = await openDialog('Liste bearbeiten', (close) => form({
            async onsubmit({ name, description }) {
                setOpenList((await api('PATCH', `/api/lists/${list.id}`, { name, description })).list);
                close();
            },
        },
        field('Name', h('input', { name: 'name', type: 'text', maxlength: 100, value: list.name, required: true, autocomplete: 'off' })),
        field('Beschreibung (optional)', h('textarea', { name: 'description', maxlength: 1000, rows: 3, value: list.description ?? '' })),
        h('div', { class: 'dialog-actions' },
            h('button', { type: 'button', class: 'button danger push', onclick: () => close('delete') }, icon('trash'), 'Liste löschen'),
            h('button', { type: 'button', class: 'button', onclick: () => close() }, 'Abbrechen'),
            h('button', { type: 'submit', class: 'button primary' }, 'Speichern'))));
        if (result !== 'delete') return;
        const others = list.visibility === 'private' ? '' : ' Auch alle anderen verlieren den Zugriff.';
        if (!(await confirmDialog('Liste löschen?', `„${list.name}“ wird mit allen Einträgen endgültig gelöscht.${others}`, 'Liste löschen'))) return;
        leaveAfter(() => api('DELETE', `/api/lists/${list.id}`), 'Liste gelöscht');
    }

    async function leaveList() {
        const list = state.open.server;
        if (!(await confirmDialog('Liste verlassen?', `Du verlierst den Zugriff auf „${list.name}“, bis dich ${list.owner} wieder einlädt.`, 'Liste verlassen'))) return;
        leaveAfter(() => api('DELETE', `/api/lists/${list.id}/members/${state.user.id}`), 'Du hast die Liste verlassen');
    }

    async function leaveAfter(action, message) {
        const back = home();
        try {
            await action();
            navigate(back, { replace: true });
            toast(message);
        } catch (err) {
            toast(err.message);
        }
    }

    function update() {
        const open = state.open;
        if (!open) return;
        if (open.gone || (!open.server && open.error)) {
            ui = null;
            replace(el, h('div', { class: 'card empty' },
                h('h2', {}, open.gone ? 'Liste nicht verfügbar' : 'Liste konnte nicht geladen werden'),
                h('p', {}, (open.gone ?? open.error).message),
                open.gone ? h('a', { class: 'button', href: '/' }, state.user ? 'Zu meinen Listen' : 'Zur Startseite')
                    : h('button', { type: 'button', class: 'button', onclick: refreshOpenList }, 'Erneut versuchen')));
            return;
        }
        if (!open.server) return;
        if (!ui || ui.role !== open.server.role) build();
        ui.update();
        if (showShare && canManage(open.server)) { showShare = false; shareDialog(); }
    }

    openList(ref);
    return { el, title: 'Liste', update, destroy: closeList };
}

// Same normalisation as on the server, so that comparisons during conflict detection match
const clean = (text) => text.replace(/\s+/g, ' ').normalize('NFC').trim();

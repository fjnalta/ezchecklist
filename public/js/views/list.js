import { api } from '../api.js';
import { h, icon, replace, uuid } from '../dom.js';
import { dragRow } from '../drag.js';
import { diffItem, endPosition, moveItem, progress } from '../ops.js';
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
    const groups = () => state.open?.server?.groups ?? [];
    const contents = () => (ref.token ? `/api/shared/${ref.token}` : `/api/lists/${ref.id}`);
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
        // data-zone marks the places where a row can be dropped.
        const ungrouped = h('div', { 'data-zone': '' }, open);
        const sections = h('div');
        const board = h('div', {}, ungrouped, sections);
        const adder = !readonly && addForm();
        const announce = h('p', { class: 'visually-hidden', 'aria-live': 'polite' });
        const done = h('ul', { class: 'card items', 'aria-label': 'Erledigte Einträge' });
        const doneTitle = h('h2');
        const doneSection = h('section', {},
            h('div', { class: 'done-head' }, doneTitle,
                !readonly && h('button', { type: 'button', class: 'button plain danger compact', onclick: clearDone }, 'Alle löschen')),
            done);
        const empty = h('div', { class: 'empty' });

        const create = (movable) => () => {
            let current;
            const row = itemRow({
                readonly,
                ...(movable && {
                    onGrab: (event) => dragRow(event, {
                        row: row.el, root: board, onDrop: ({ zone, beforeId }) => move(current, zone || null, beforeId),
                    }),
                    onStep: (direction) => step(current, direction),
                }),
                onToggle: (value) => {
                    if (value) { change(current, { type: 'update', changes: { done: true } }); return; }
                    row.update(current); // stays checked until the user has confirmed
                    reset(current);
                },
                onEdit: () => editItem(current),
            });
            rows.set(row.el, (item) => { current = item; row.update(item); });
            return row.el;
        };
        const update = (rowEl, item) => rows.get(rowEl)(item);

        /** With the arrow keys an item also leaves its group at the top and bottom. */
        async function step(item, direction) {
            const items = visibleItems().filter((i) => !i.done);
            const zones = [null, ...groups().map((g) => g.id)];
            const rowsOf = (zone) => items.filter((i) => i.groupId === zone);
            const { groupId } = items.find((i) => i.id === item.id) ?? {};
            const at = zones.indexOf(groupId ?? null);
            const siblings = rowsOf(zones[at]);
            const index = siblings.findIndex((i) => i.id === item.id);
            const stays = direction < 0 ? index > 0 : index < siblings.length - 1;
            if (stays) await move(item, zones[at], (direction < 0 ? siblings[index - 1] : siblings[index + 2])?.id ?? null);
            else if (zones[at + direction] === undefined) return;
            else await move(item, zones[at + direction], direction < 0 ? null : rowsOf(zones[at + 1])[0]?.id ?? null);

            board.querySelector(`[data-key="${item.id}"] .grip`)?.focus();
            const now = visibleItems().filter((i) => !i.done);
            const zone = now.find((i) => i.id === item.id)?.groupId ?? null;
            const mates = now.filter((i) => i.groupId === zone);
            announce.textContent = `${item.name}: ${groups().find((g) => g.id === zone)?.name ?? 'Ohne Gruppe'}, Platz ${mates.findIndex((i) => i.id === item.id) + 1} von ${mates.length}`;
        }

        const createGroup = (group) => {
            const id = `group-${group.id}`;
            const heading = h('h2', { id });
            const list = h('ul', { class: 'card items', 'aria-labelledby': id });
            const vacant = h('p', { class: 'card vacant soft small' }, 'Keine offenen Einträge');
            let current;
            const add = !readonly && h('button', { type: 'button', class: 'icon-button', onclick: () => adder.startIn(group.id) }, icon('plus'));
            const manage = !readonly && h('button', { type: 'button', class: 'icon-button', onclick: () => editGroup(current) }, icon('edit'));
            const section = h('section', { class: 'group', 'data-zone': group.id }, h('div', { class: 'group-head' }, heading, add, manage), list, vacant);
            rows.set(section, (next, items) => {
                current = next;
                heading.textContent = next.name;
                if (add) add.setAttribute('aria-label', `Eintrag in ${next.name} hinzufügen`);
                if (manage) manage.setAttribute('aria-label', `Gruppe ${next.name} bearbeiten`);
                const own = items.filter((i) => i.groupId === next.id);
                reconcile(list, own, create(true), update);
                vacant.hidden = own.length > 0;
            });
            return section;
        };

        replace(el,
            h('div', { class: 'list-head' },
                h('div', { class: 'list-title' },
                    state.user && h('a', { class: 'icon-button', href: home(), 'aria-label': 'Zurück zur Übersicht' }, icon('back')),
                    title, actions),
                state.open.server.role === 'admin' && h('p', { class: 'admin-note' }, icon('shield'), `Du bearbeitest als Admin die Liste von ${state.open.server.owner}.`),
                description, bar,
                h('div', { class: 'list-meta' }, count, kindSlot)),
            adder && adder.el,
            board, empty,
            !readonly && h('div', { class: 'group-new' }, h('button', { type: 'button', class: 'button plain compact', onclick: newGroup }, icon('plus'), 'Neue Gruppe')),
            doneSection, announce);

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
                // First out of the old place, then into the new one: rows are never shown twice.
                reconcile(open, openItems.filter((i) => !i.groupId), create(true), update);
                reconcile(sections, groups(), createGroup, (section, group) => rows.get(section)(group, openItems));
                reconcile(done, doneItems, create(false), update);
                if (adder) adder.update();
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
        const group = h('select', { 'aria-label': 'Gruppe für neue Einträge' });
        let shown;
        const el = h('form', {
            class: 'add-form',
            onsubmit: (event) => {
                event.preventDefault();
                const value = clean(name.value);
                name.focus();
                if (!value) return;
                const groupId = group.value || null;
                change({ id: uuid(), name: value }, {
                    type: 'create',
                    changes: { name: value, quantity: clean(quantity.value) || null, groupId, position: endPosition(visibleItems(), groupId) },
                });
                name.value = '';
                quantity.value = '';
            },
        }, name, quantity, h('button', { type: 'submit', class: 'button primary', 'aria-label': 'Hinzufügen' }, icon('plus')), group);
        return {
            el,
            startIn(groupId) { group.value = groupId; name.focus(); },
            update() {
                group.hidden = !groups().length;
                const signature = JSON.stringify(groups());
                if (signature === shown) return;
                shown = signature;
                replace(group, groupOptions(group.value));
                if (!group.value) group.value = ''; // the selected group has been deleted
            },
        };
    }

    const groupOptions = (selected) => [{ id: '', name: 'Ohne Gruppe' }, ...groups()].map((g) => h('option', { value: g.id, selected: g.id === (selected ?? '') }, g.name));

    /** Asks first: an accidental tap would discard who checked the item off. */
    async function reset(item) {
        if (!(await confirmDialog('Eintrag zurücksetzen?', `„${item.name}“ ist dann wieder offen.`, 'Zurücksetzen', { danger: false }))) return;
        // Somebody else may have reset or deleted it while the dialog was open.
        const now = visibleItems().find((i) => i.id === item.id);
        if (now?.done) await change(now, { type: 'update', changes: { done: false } });
    }

    /** Usually changes one item, see moveItem(). */
    async function move(item, groupId, beforeId) {
        for (const { item: affected, changes } of moveItem(visibleItems(), item.id, groupId, beforeId)) {
            await change(affected, { type: 'update', changes });
        }
    }

    async function newGroup() {
        await openDialog('Neue Gruppe', (close) => form({
            async onsubmit({ name }) {
                setOpenList((await api('POST', `${contents()}/groups`, { name })).list);
                close();
            },
        },
        field('Name', h('input', { name: 'name', type: 'text', maxlength: 60, required: true, autocomplete: 'off', placeholder: 'z. B. Obst und Gemüse', 'data-autofocus': true })),
        h('div', { class: 'dialog-actions' },
            h('button', { type: 'button', class: 'button', onclick: () => close() }, 'Abbrechen'),
            h('button', { type: 'submit', class: 'button primary' }, 'Gruppe anlegen'))));
    }

    async function editGroup(group) {
        const order = groups().map((g) => g.id);
        const index = order.indexOf(group.id);
        const result = await openDialog('Gruppe bearbeiten', (close) => {
            const shift = (direction, label) => h('button', { type: 'button', class: 'button', disabled: order[index + direction] === undefined, onclick: () => close(direction) }, label);
            return form({
                async onsubmit({ name }) {
                    setOpenList((await api('PATCH', `${contents()}/groups/${group.id}`, { name })).list);
                    close();
                },
            },
            field('Name', h('input', { name: 'name', type: 'text', maxlength: 60, required: true, autocomplete: 'off', value: group.name })),
            order.length > 1 && h('div', { class: 'shift-row' }, shift(-1, 'Nach oben'), shift(1, 'Nach unten')),
            h('div', { class: 'dialog-actions' },
                h('button', { type: 'button', class: 'button danger push', onclick: () => close('delete') }, icon('trash'), 'Löschen'),
                h('button', { type: 'button', class: 'button', onclick: () => close() }, 'Abbrechen'),
                h('button', { type: 'submit', class: 'button primary' }, 'Speichern')));
        });
        if (!result) return;
        try {
            if (result === 'delete') {
                const used = visibleItems().some((i) => i.groupId === group.id);
                if (used && !(await confirmDialog('Gruppe löschen?', `Die Einträge aus „${group.name}“ bleiben erhalten und stehen dann ohne Gruppe auf der Liste.`, 'Gruppe löschen'))) return;
                setOpenList((await api('DELETE', `${contents()}/groups/${group.id}`)).list);
                toast(`Gruppe „${group.name}“ gelöscht`);
            } else {
                [order[index], order[index + result]] = [order[index + result], order[index]];
                setOpenList((await api('PUT', `${contents()}/groups/order`, { ids: order })).list);
            }
        } catch (err) {
            toast(err.message);
        }
    }

    async function editItem(item) {
        const result = await openDialog('Eintrag bearbeiten', (close) => {
            const name = h('input', { name: 'name', type: 'text', maxlength: 200, value: item.name, autocomplete: 'off', required: true });
            const quantity = h('input', { name: 'quantity', type: 'text', maxlength: 50, value: item.quantity ?? '', autocomplete: 'off' });
            const group = h('select', { name: 'group' }, groupOptions(item.groupId));
            return form({
                async onsubmit() {
                    if (!clean(name.value)) { name.setAttribute('aria-invalid', 'true'); name.focus(); return; }
                    close({ name: clean(name.value), quantity: clean(quantity.value) || null, groupId: group.value || null });
                },
            },
            field('Bezeichnung', name), field('Menge (optional)', quantity), groups().length > 0 && field('Gruppe', group),
            h('div', { class: 'dialog-actions' },
                h('button', { type: 'button', class: 'button danger push', onclick: () => close('delete') }, icon('trash'), 'Löschen'),
                h('button', { type: 'button', class: 'button', onclick: () => close() }, 'Abbrechen'),
                h('button', { type: 'submit', class: 'button primary' }, 'Speichern')));
        });
        if (result === 'delete') {
            await change(item, { type: 'delete' });
            toast(`„${item.name}“ gelöscht`, { action: 'Rückgängig', onAction: () => restore([item]) });
        } else if (result) {
            const { groupId } = result;
            const moved = groupId !== (item.groupId ?? null) && { groupId, position: endPosition(visibleItems(), groupId) };
            const diff = diffItem(item, result) ?? (moved ? {} : null);
            if (diff && moved) diff.changes = { ...diff.changes, ...moved };
            if (diff) change({ ...item, name: result.name }, { type: 'update', ...diff });
        }
    }

    async function restore(items) {
        for (const { name, quantity, done, groupId = null, position } of items) await change({ id: uuid(), name }, { type: 'create', changes: { name, quantity, done, groupId, position } });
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

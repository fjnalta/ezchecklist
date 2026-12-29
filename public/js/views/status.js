import { h, icon, replace, uuid } from '../dom.js';
import { discardOp, enqueue, failedOps, pendingCount, state, storageIsPersistent } from '../store.js';
import { openDialog } from '../ui.js';

const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);

/** Banners below the top bar: offline, waiting changes and changes that need a decision */
export function statusBanners(container) {
    let shown;
    let slow = false;
    let timer;

    function update() {
        const waiting = pendingCount();
        const failed = failedOps().length;
        // Normal saving takes milliseconds and should not make the page flicker.
        if (!waiting) { clearTimeout(timer); timer = null; slow = false; }
        else if (!timer) timer = setTimeout(() => { slow = true; update(); }, 1500);

        const signature = [state.online, waiting, failed, slow].join();
        if (signature === shown) return;
        shown = signature;
        replace(container,
            !state.online && h('div', { class: 'banner', 'data-status': 'offline' }, icon('cloudOff'), h('p', {}, waiting
                ? `Keine Verbindung. ${plural(waiting, 'Eine Änderung wird', 'Änderungen werden')} ${storageIsPersistent() ? 'hier gespeichert und später übertragen' : 'später übertragen, lass die Seite solange offen'}.`
                : 'Keine Verbindung. Du siehst den letzten bekannten Stand.')),
            state.online && slow && waiting > 0 && h('div', { class: 'banner', 'data-status': 'waiting' }, icon('refresh'),
                h('p', {}, `${plural(waiting, 'Eine Änderung wird', 'Änderungen werden')} noch übertragen.`)),
            failed > 0 && h('div', { class: 'banner problem', 'data-status': 'failed' },
                h('p', {}, `${plural(failed, 'Eine Änderung konnte', 'Änderungen konnten')} nicht gespeichert werden.`),
                h('button', { type: 'button', class: 'button compact', onclick: resolveDialog }, 'Ansehen')));
    }
    return update;
}

const describe = ({ name, quantity }) => [name, quantity && `(${quantity})`].filter(Boolean).join(' ');

/** Lets the user decide about every change that the server did not accept. */
function resolveDialog() {
    return openDialog('Nicht gespeicherte Änderungen', (close) => {
        const body = h('ul', { class: 'stack' });
        const act = (action) => async () => { await action(); render(); };

        function render() {
            const ops = failedOps();
            if (!ops.length) { close(); return; }
            replace(body, ops.map((op) => {
                const { label = 'Eintrag', changes = {}, error } = op;
                const mine = op.type === 'delete' ? 'gelöscht' : describe({ name: changes.name ?? label, quantity: changes.quantity });
                const again = { token: op.token, listId: op.listId, label, createdAt: op.createdAt };
                let retry;
                if (error.code === 'ITEM_CONFLICT') {
                    retry = ['Meine Fassung übernehmen', async () => {
                        await discardOp(op);
                        await enqueue({ ...again, type: 'update', itemId: op.itemId, changes });
                    }];
                } else if (error.code === 'ITEM_NOT_FOUND') {
                    retry = ['Neu anlegen', async () => {
                        await discardOp(op);
                        await enqueue({ ...again, type: 'create', itemId: uuid(), changes: { quantity: null, ...changes, name: changes.name ?? label } });
                    }];
                } else {
                    retry = ['Erneut versuchen', async () => {
                        await discardOp(op);
                        await enqueue({ ...again, type: op.type, itemId: op.itemId, changes: op.changes, expected: op.expected });
                    }];
                }
                return h('li', { class: 'card padded stack' },
                    h('p', {}, error.message),
                    h('p', { class: 'small' }, 'Deine Fassung: ', h('b', {}, mine),
                        error.item && [h('br'), 'Aktuell auf der Liste: ', h('b', {}, describe(error.item))]),
                    h('div', { class: 'dialog-actions' },
                        h('button', { type: 'button', class: 'button', onclick: act(() => discardOp(op)) }, 'Verwerfen'),
                        h('button', { type: 'button', class: 'button primary', onclick: act(retry[1]) }, retry[0])));
            }));
        }
        render();
        return body;
    });
}

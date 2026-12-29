import { h, icon } from '../dom.js';

/**
 * One row of a list. Tapping anywhere checks the item off, the pencil opens the
 * editor. With onGrab(event) and onStep(-1 or 1) it gets a handle for moving it
 * with the pointer or the arrow keys.
 */
export function itemRow({ onToggle, onEdit, onGrab, onStep, readonly = false }) {
    const box = h('input', { type: 'checkbox', disabled: readonly, onchange: () => onToggle(box.checked) });
    const name = h('span', { class: 'name' });
    const quantity = h('span', { class: 'quantity' });
    const edit = onEdit && !readonly && h('button', { type: 'button', class: 'icon-button', onclick: () => onEdit() }, icon('edit'));
    const grip = onGrab && !readonly && h('button', {
        type: 'button', class: 'icon-button grip', title: 'Ziehen oder Pfeiltasten benutzen',
        onpointerdown: onGrab,
        onkeydown: (event) => {
            const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
            if (!step) return;
            event.preventDefault();
            onStep(step);
        },
    }, icon('grip'));
    const el = h('li', { class: 'item' }, h('label', {}, box, name, quantity), edit, grip);
    return {
        el,
        update(item) {
            box.checked = item.done;
            name.textContent = item.name;
            quantity.textContent = item.quantity ?? '';
            quantity.hidden = !item.quantity;
            el.classList.toggle('done', item.done);
            el.classList.toggle('pending', Boolean(item.pending));
            if (edit) edit.setAttribute('aria-label', `${item.name} bearbeiten`);
            if (grip) grip.setAttribute('aria-label', `${item.name} verschieben`);
        },
    };
}

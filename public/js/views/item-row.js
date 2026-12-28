import { h, icon } from '../dom.js';

/** One row of a list. Tapping anywhere checks the item off, the pencil opens the editor. */
export function itemRow({ onToggle, onEdit, readonly = false }) {
    const box = h('input', { type: 'checkbox', disabled: readonly, onchange: () => onToggle(box.checked) });
    const name = h('span', { class: 'name' });
    const quantity = h('span', { class: 'quantity' });
    const edit = onEdit && !readonly && h('button', { type: 'button', class: 'icon-button', onclick: () => onEdit() }, icon('edit'));
    const el = h('li', { class: 'item' }, h('label', {}, box, name, quantity), edit);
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
        },
    };
}

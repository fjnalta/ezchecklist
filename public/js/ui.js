import { ApiError } from './api.js';
import { h, icon, replace } from './dom.js';

/** Short message at the bottom, optionally with one action such as "undo" */
export function toast(text, { action, onAction, duration = action ? 7000 : 4500 } = {}) {
    const el = h('div', { class: 'toast' }, h('p', {}, text));
    const remove = () => { clearTimeout(timer); el.remove(); };
    if (action) el.append(h('button', { type: 'button', onclick: () => { remove(); onAction(); } }, action));
    const timer = setTimeout(remove, duration);
    const area = placeToasts();
    area.append(el);
    while (area.children.length > 3) area.firstElementChild.remove();
}

/** A modal dialog covers everything else, so messages have to live inside the topmost one. */
function placeToasts() {
    const area = document.getElementById('toasts');
    const parent = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
    if (area.parentNode !== parent) parent.append(area);
    return area;
}

/** Opens a modal dialog. build(close) returns the content. Resolves with the value passed to close(). */
export function openDialog(title, build) {
    return new Promise((resolve) => {
        let result;
        const close = (value) => { result = value; dialog.close(); };
        const id = `dialog-${Date.now()}`;
        const dialog = h('dialog', { 'aria-labelledby': id, tabindex: '-1' },
            h('div', { class: 'dialog-head' },
                h('h2', { id }, title),
                h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Schließen', onclick: () => close() }, icon('close'))),
            h('div', { class: 'dialog-body' }, build(close)));
        dialog.addEventListener('close', () => {
            placeToasts();
            dialog.remove();
            resolve(result);
        });
        // Tap outside closes, but only if there is nothing to lose.
        dialog.addEventListener('click', (e) => { if (e.target === dialog && !dialog.querySelector('form')) close(); });
        document.body.append(dialog);
        dialog.showModal();
        // Without a natural first field the dialog itself gets the focus, not its close button.
        (dialog.querySelector('[data-autofocus]') ?? dialog).focus();
    });
}

export function confirmDialog(title, text, confirmLabel, { danger = true } = {}) {
    return openDialog(title, (close) => [
        h('p', {}, text),
        h('div', { class: 'dialog-actions' },
            h('button', { type: 'button', class: 'button', onclick: () => close(false) }, 'Abbrechen'),
            h('button', { type: 'button', class: `button ${danger ? 'danger' : 'primary'}`, onclick: () => close(true) }, confirmLabel)),
    ]);
}

let fieldId = 0;
/** Labelled form field. Errors are attached with showFormError(). */
export function field(label, control, hint) {
    const id = `field-${++fieldId}`;
    control.id = id;
    const describedBy = hint ? `${id}-hint` : null;
    if (describedBy) control.setAttribute('aria-describedby', describedBy);
    return h('div', { class: 'field' }, h('label', { for: id }, label), control, hint && h('p', { class: 'hint', id: describedBy }, hint));
}

/**
 * Form with loading and error states. onsubmit(data) may throw an error; if it
 * names a field, the message shows up right there. Entries are always kept.
 */
export function form({ class: className = 'stack', onsubmit }, ...children) {
    const general = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const el = h('form', { class: className, novalidate: true }, general, ...children);
    let busy = false;
    el.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        clearFormError(el, general);
        const button = event.submitter ?? el.querySelector('button[type=submit]');
        busy = true;
        button?.setAttribute('aria-busy', 'true');
        try {
            await onsubmit(Object.fromEntries(new FormData(el)));
        } catch (err) {
            showFormError(el, general, err);
        } finally {
            busy = false;
            button?.removeAttribute('aria-busy');
        }
    });
    return el;
}

function clearFormError(el, general) {
    general.hidden = true;
    for (const e of el.querySelectorAll('.field .error')) e.remove();
    for (const c of el.querySelectorAll('[aria-invalid]')) c.removeAttribute('aria-invalid');
}

function showFormError(el, general, err) {
    if (!(err instanceof ApiError)) {
        console.error(err);
        err = new ApiError('Da ist etwas schiefgelaufen. Bitte versuche es noch einmal.');
    }
    const control = err.details?.field && el.elements.namedItem(err.details.field);
    const wrapper = control?.closest?.('.field');
    if (wrapper) {
        control.setAttribute('aria-invalid', 'true');
        wrapper.append(h('p', { class: 'error', role: 'alert' }, err.message));
        control.focus();
    } else {
        replace(general, err.message);
        general.hidden = false;
        general.scrollIntoView({ block: 'nearest' });
    }
}

export const loading = (text = 'Wird geladen …') => h('div', { class: 'loading', role: 'status' }, text);

/** Progress bar made of slices. Long lists are summarised in 24 slices. */
export function progressBar({ total, done }) {
    const slices = Math.min(Math.max(total, 1), 24);
    // Full only if everything is done, and visible as soon as one item is.
    const on = total === 0 ? 0 : done === total ? slices : Math.min(slices - 1, Math.max(done ? 1 : 0, Math.floor((done / total) * slices)));
    return h('div', { class: 'progress', 'aria-hidden': 'true' }, Array.from({ length: slices }, (_, i) => h('i', { class: i < on ? 'on' : '' })));
}

const KINDS = {
    private: ['lock', 'Privat'],
    shared: ['people', 'Geteilt'],
    public: ['globe', 'Öffentlich'],
};
export function kind(list) {
    const [name, label] = KINDS[list.visibility];
    const foreign = list.role !== 'owner' && list.role !== 'link';
    return h('span', { class: 'kind' }, icon(name), h('span', {}, foreign ? `von ${list.owner}` : label));
}

/** Display names are not unique, so the username is added wherever people are told apart. */
export const fullName = (displayName, username) => (displayName === username ? username : `${displayName} (${username})`);

export function countText({ total, done }) {
    if (!total) return 'Noch leer';
    if (done === total) return 'Alles erledigt';
    return `${total - done} von ${total} offen`;
}

/** Owners and administrators may change a list itself, not only its items. */
export const canManage = (list) => list.role === 'owner' || list.role === 'admin';

/** Keeps existing rows (and their focus) while bringing them into the given order. */
export function reconcile(container, items, create, update) {
    const existing = new Map([...container.children].map((el) => [el.dataset.key, el]));
    let position = container.firstElementChild;
    for (const item of items) {
        let el = existing.get(item.id);
        if (el) existing.delete(item.id);
        else { el = create(item); el.dataset.key = item.id; }
        update(el, item);
        if (el === position) position = position.nextElementSibling;
        else container.insertBefore(el, position);
    }
    for (const el of existing.values()) el.remove();
}

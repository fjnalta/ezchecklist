import { h } from '../dom.js';
import { progress } from '../ops.js';
import { state } from '../store.js';
import { countText, progressBar } from '../ui.js';
import { itemRow } from './item-row.js';

/** Welcome page for visitors with a small list to try out */
export function homeView() {
    const items = [
        { id: 'a', name: 'Tomaten', quantity: '6', done: true },
        { id: 'b', name: 'Spaghetti', quantity: '500 g', done: true },
        { id: 'c', name: 'Basilikum', quantity: '1 Topf', done: false },
        { id: 'd', name: 'Parmesan', quantity: null, done: false },
    ];
    const count = h('p', { class: 'soft small' });
    const bar = h('div');
    const update = () => {
        count.textContent = countText(progress(items));
        bar.replaceChildren(progressBar(progress(items)));
    };
    const rows = items.map((item) => {
        const row = itemRow({ onToggle: (done) => { item.done = done; row.update(item); update(); } });
        row.update(item);
        return row.el;
    });
    update();

    const el = h('div', { class: 'welcome' },
        h('div', {},
            h('h1', {}, 'Einkaufen und abhaken, gemeinsam.'),
            h('p', { class: 'lead' }, 'Lege Listen an und teile sie mit wem du willst. Was jemand abhakt, sehen alle sofort. Auch ohne Netz im Supermarkt geht nichts verloren.'),
            h('div', { class: 'actions' },
                state.registrationEnabled && h('a', { class: 'button primary', href: '/register' }, 'Konto anlegen'),
                h('a', { class: `button ${state.registrationEnabled ? '' : 'primary'}`, href: '/login' }, 'Anmelden'))),
        h('div', { class: 'card demo' },
            h('div', { class: 'demo-head' }, h('h2', {}, 'Pasta am Freitag'), bar, count),
            h('ul', { class: 'items' }, rows)));
    return { el, title: null };
}

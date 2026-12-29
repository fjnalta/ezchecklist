import { h } from './dom.js';

const START_DISTANCE = 4;
const SCROLL_TOP = 130; // the top bar and the form for new items cover this area
const SCROLL_BOTTOM = 70;
const SCROLL_SPEED = 9;

/**
 * Moves a row with finger, pen or mouse; call it on pointerdown of its handle.
 * The row itself stays where it is until it is dropped (otherwise browsers
 * abort the gesture). A copy follows the pointer and a line marks the target.
 *
 * Targets are the elements with data-zone inside root, their rows have the
 * class "item". onDrop({ zone, beforeId }) gets beforeId null for the end.
 */
export function dragRow(event, { row, root, onDrop }) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);

    const startY = event.clientY;
    let y = startY;
    let ghost = null;
    let marker;
    let offset;
    let target;
    let frame;

    function start() {
        const rect = row.getBoundingClientRect();
        offset = startY - rect.top;
        ghost = row.cloneNode(true);
        ghost.classList.add('drag-ghost');
        ghost.setAttribute('aria-hidden', 'true');
        ghost.inert = true;
        Object.assign(ghost.style, { left: `${rect.left}px`, width: `${rect.width}px` });
        marker = h('div', { class: 'drop-marker' });
        document.body.append(marker, ghost);
        row.classList.add('dragging');
        frame = requestAnimationFrame(tick);
    }

    /** Every frame, because the page may scroll below a resting finger. */
    function tick() {
        if (y < SCROLL_TOP) window.scrollBy(0, -SCROLL_SPEED);
        else if (y > window.innerHeight - SCROLL_BOTTOM) window.scrollBy(0, SCROLL_SPEED);
        show();
        frame = requestAnimationFrame(tick);
    }

    function show() {
        ghost.style.top = `${y - offset}px`;
        const zones = [...root.querySelectorAll('[data-zone]')];
        const zone = zones.filter((z) => z.getBoundingClientRect().top <= y).at(-1) ?? zones[0];
        const rows = [...zone.querySelectorAll('.item')];
        const next = rows.find((r) => { const rect = r.getBoundingClientRect(); return y < rect.top + rect.height / 2; });
        target = { zone: zone.dataset.zone, beforeId: next?.dataset.key ?? null };
        const area = zone.getBoundingClientRect();
        const line = next ? next.getBoundingClientRect().top : rows.length ? rows.at(-1).getBoundingClientRect().bottom : area.bottom;
        Object.assign(marker.style, { top: `${line - 2}px`, left: `${area.left}px`, width: `${area.width}px` });
    }

    function move(e) {
        if (e.pointerId !== event.pointerId) return;
        y = e.clientY;
        if (!ghost && Math.abs(y - startY) >= START_DISTANCE) start();
    }

    function finish(drop) {
        cancelAnimationFrame(frame);
        for (const [type, fn] of listeners) handle.removeEventListener(type, fn);
        document.removeEventListener('keydown', escape, true);
        if (!ghost) return;
        if (drop) show(); // the last movement may be newer than the last frame
        ghost.remove();
        marker.remove();
        row.classList.remove('dragging');
        // Dropping a row before itself means that it stays where it is.
        if (drop && target.beforeId !== row.dataset.key) onDrop(target);
    }
    const escape = (e) => { if (e.key === 'Escape') { e.preventDefault(); finish(false); } };
    const listeners = [
        ['pointermove', move],
        ['pointerup', (e) => { move(e); finish(true); }],
        ['pointercancel', () => finish(false)],
        ['lostpointercapture', () => finish(false)],
    ];
    for (const [type, fn] of listeners) handle.addEventListener(type, fn);
    document.addEventListener('keydown', escape, true);
}

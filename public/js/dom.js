/**
 * Creates DOM elements. Strings always end up as text nodes and never as HTML,
 * which rules out XSS through list contents.
 */
export function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props ?? {})) {
        if (value === undefined || value === null || value === false) continue;
        if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
        else if (key === 'class') el.className = value;
        else if (['value', 'checked', 'disabled', 'selected'].includes(key)) el[key] = value;
        else el.setAttribute(key, value === true ? '' : value);
    }
    append(el, children);
    return el;
}

export function append(el, children) {
    for (const child of children.flat(Infinity)) {
        if (child !== null && child !== undefined && child !== false) el.append(child);
    }
}

export function replace(el, ...children) {
    el.replaceChildren();
    append(el, children);
}

const ICONS = {
    plus: 'M12 5v14M5 12h14',
    back: 'M15 5l-7 7 7 7',
    check: 'M5 12.5l4.5 4.5L19 7.5',
    edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
    grip: 'M5 9.5h14M5 14.5h14',
    share: 'M12 15V4M8 7.5L12 3.5l4 4M7 11H5.5v9h13v-9H17',
    trash: 'M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10.5 11v5M13.5 11v5',
    lock: 'M6.5 11h11v9h-11zM8.5 11V8a3.5 3.5 0 017 0v3',
    people: 'M9 11.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20a6.5 6.5 0 0113 0M16 4.8a3.5 3.5 0 010 6.4M18 14.2a6.5 6.5 0 013.5 5.8',
    globe: 'M12 3.5a8.5 8.5 0 100 17 8.5 8.5 0 000-17zM3.5 12h17M12 3.5c5 5 5 12 0 17M12 3.5c-5 5-5 12 0 17',
    copy: 'M9 9h11v11H9zM5.5 15H4V4h11v1.5',
    refresh: 'M19.5 12a7.5 7.5 0 11-2.2-5.3L20 9.5M20 4.5v5h-5',
    leave: 'M14 4.5H5v15h9M10 12h10M16.5 8.5L20 12l-3.5 3.5',
    close: 'M6 6l12 12M18 6L6 18',
    shield: 'M12 3.5l7.5 2.7v5.3c0 4.6-3.1 7.7-7.5 9-4.4-1.3-7.5-4.4-7.5-9V6.2zM8.5 12l2.5 2.5 4.5-5',
    search: 'M10.5 17a6.5 6.5 0 100-13 6.5 6.5 0 000 13zM15.5 15.5L20 20',
    user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4.5 20.5a7.5 7.5 0 0115 0',
    cloudOff: 'M4 4l16 16M7.5 9A5 5 0 007 19h10M10.5 6.2A5.5 5.5 0 0117.5 11a4 4 0 012.7 6.6',
};

export function icon(name) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', ICONS[name]);
    svg.append(path);
    return svg;
}

/** randomUUID() only exists on HTTPS, the app has to work on http:// in the LAN as well. */
export function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

import { h, icon, replace } from './dom.js';
import { init, onNotice, pendingCount, state, storageIsPersistent, subscribe } from './store.js';
import { toast } from './ui.js';
import { adminView } from './views/admin.js';
import { loginView, registerView } from './views/auth.js';
import { homeView } from './views/home.js';
import { listView } from './views/list.js';
import { overviewView } from './views/overview.js';
import { settingsView } from './views/settings.js';
import { statusBanners } from './views/status.js';

const main = document.getElementById('main');
const nav = document.getElementById('nav');
let view = null;
let viewKey = null;

/** Only paths inside the app are valid targets after signing in. */
function safeNext(value) {
    let url;
    try {
        url = new URL(value ?? '/', location.origin);
    } catch {
        return '/';
    }
    if (url.origin !== location.origin || url.pathname === '/login' || url.pathname === '/register') return '/';
    return url.pathname + url.search;
}

/** Chooses the view for the current address. A view is only rebuilt when its key changes. */
function route() {
    const { pathname, searchParams } = new URL(location.href);
    const user = state.user?.id ?? 'guest';
    const context = { navigate, next: safeNext(searchParams.get('next')) };
    let match;
    if (pathname === '/') return state.user ? [`overview:${user}`, () => overviewView(context)] : ['home', () => homeView(context)];
    if (pathname === '/login' || pathname === '/register') {
        if (state.user) return ['redirect', () => redirect(context.next)];
        return [pathname, () => (pathname === '/login' ? loginView(context) : registerView(context))];
    }
    if ((match = /^\/s\/([\w-]+)$/.exec(pathname))) return [`shared:${match[1]}:${user}`, () => listView({ ...context, ref: { token: match[1] } })];
    if ((match = /^\/lists\/([\w-]+)$/.exec(pathname))) {
        if (!state.user) return ['redirect', () => redirect(`/login?next=${encodeURIComponent(pathname)}`)];
        return [`list:${match[1]}:${user}`, () => listView({ ...context, ref: { id: match[1] }, openShare: searchParams.has('share') })];
    }
    if (pathname === '/settings') {
        if (!state.user) return ['redirect', () => redirect('/login?next=/settings')];
        return [`settings:${user}`, () => settingsView(context)];
    }
    // Everybody else sees the regular "not found" page.
    if ((pathname === '/admin' || pathname === '/admin/lists') && state.user?.isAdmin) {
        return [`${pathname}:${user}`, () => adminView({ ...context, tab: pathname === '/admin' ? 'users' : 'lists' })];
    }
    return ['not-found', () => ({
        title: 'Nicht gefunden',
        el: h('div', { class: 'empty' }, h('h2', {}, 'Diese Seite gibt es nicht'), h('a', { class: 'button', href: '/' }, 'Zur Startseite')),
    })];
}

function redirect(path) {
    history.replaceState(null, '', path);
    return null;
}

function render() {
    renderNav();
    updateStatus();
    let [key, create] = route();
    while (key === 'redirect') { create(); [key, create] = route(); }
    if (key !== viewKey) {
        const first = viewKey === null;
        view?.destroy?.();
        for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
        viewKey = key;
        view = create();
        document.title = view.title ? `${view.title} – ezChecklist` : 'ezChecklist';
        replace(main, view.el);
        window.scrollTo(0, 0);
        if (!first) main.focus({ preventScroll: true });
    }
    view.update?.();
}

let navFor;
function renderNav() {
    const signature = `${state.user?.displayName}|${state.user?.isAdmin}|${location.pathname}`;
    if (signature === navFor) return;
    navFor = signature;
    replace(nav,
        state.user?.isAdmin && h('a', { href: '/admin', 'aria-current': location.pathname.startsWith('/admin') ? 'page' : null, 'aria-label': 'Verwaltung' }, icon('shield'), h('span', { class: 'wide-only' }, 'Verwaltung')),
        state.user ? h('a', { href: '/settings', 'aria-current': location.pathname === '/settings' ? 'page' : null, title: 'Einstellungen' }, icon('user'), h('span', {}, state.user.displayName))
        : location.pathname !== '/login' && h('a', { href: '/login' }, 'Anmelden'));
}

function navigate(path, { replace: replaceEntry = false } = {}) {
    history[replaceEntry ? 'replaceState' : 'pushState'](null, '', path);
    render();
}

document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[href]');
    if (!link || link.origin !== location.origin || link.target || link.getAttribute('href').startsWith('#')) return;
    event.preventDefault();
    navigate(link.pathname + link.search);
});
window.addEventListener('popstate', render);

// Without IndexedDB pending changes only exist in memory and would be lost.
window.addEventListener('beforeunload', (event) => {
    if (!storageIsPersistent() && pendingCount()) event.preventDefault();
});

const updateStatus = statusBanners(document.getElementById('status'));

async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return; // plain HTTP in the LAN
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || reloading) return;
        reloading = true;
        location.reload();
    });
    try {
        const registration = await navigator.serviceWorker.register('/sw.js');
        const offer = (worker) => {
            if (!worker || !navigator.serviceWorker.controller) return;
            toast('Eine neue Version ist da.', { action: 'Aktualisieren', onAction: () => worker.postMessage('activate'), duration: 60000 });
        };
        offer(registration.waiting);
        registration.addEventListener('updatefound', () => {
            const worker = registration.installing;
            worker?.addEventListener('statechange', () => { if (worker.state === 'installed') offer(worker); });
        });
        // An installed app is rarely restarted, so look for updates when it comes back to the front.
        document.addEventListener('visibilitychange', () => { if (!document.hidden) registration.update().catch(() => {}); });
    } catch (err) {
        console.warn('Service worker:', err);
    }
}

onNotice((text) => toast(text));
init().then(() => {
    subscribe(render);
    render();
    registerServiceWorker();
});

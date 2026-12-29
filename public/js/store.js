import { api, ApiError, onReachability } from './api.js';
import { openStorage } from './db.js';
import { applyOps, classifyError, confirmOp, foldIntoCreate, toRequest } from './ops.js';

const GUEST = 'guest';
const RETRY_MIN = 2000;
const RETRY_MAX = 60000;

/** Entire state of the app. Views read it and are notified via subscribe(). */
export const state = {
    user: null,
    registrationEnabled: true,
    online: true,
    ops: [], // own changes not confirmed by the server (all users of this device)
    overview: null, // { lists } or null while loading
    overviewError: null,
    open: null, // currently opened list, see openList()
};

let storage;
let sessionGeneration = 0;
const subscribers = new Set();
export const subscribe = (fn) => { subscribers.add(fn); return () => subscribers.delete(fn); };
const emit = () => subscribers.forEach((fn) => fn());

const notices = new Set();
/** Short messages from background activity, shown as toast */
export const onNotice = (fn) => notices.add(fn);
const notice = (text) => notices.forEach((fn) => fn(text));

// --- Other tabs -----------------------------------------------------------

const channel = 'BroadcastChannel' in window ? new BroadcastChannel('ezchecklist') : null;
const tellTabs = (type) => channel?.postMessage(type);
channel?.addEventListener('message', async ({ data }) => {
    if (data === 'ops') {
        state.ops = await storage.allOps();
        emit();
        if (!state.ops.some(isPending)) refreshAll();
    } else if (data === 'session') {
        await loadSession();
    }
});

// --- Session --------------------------------------------------------------

export async function init() {
    storage = await openStorage();
    state.ops = await storage.allOps();
    const cached = await storage.getCache('session');
    if (cached) {
        // Show the last known state right away, the server confirms it in the background.
        // Sessions cached before version 1.2.0 do not contain a display name yet.
        if (cached.user) cached.user.displayName ??= cached.user.username;
        Object.assign(state, cached);
        connectEvents();
        loadSession();
    } else {
        await loadSession();
    }
}

async function loadSession() {
    const generation = sessionGeneration;
    try {
        const { user, registrationEnabled } = await api('GET', '/api/session');
        if (generation !== sessionGeneration) return; // signed in or out in the meantime
        const lost = state.user && !user;
        await setSession(user, registrationEnabled);
        if (lost) notice('Du bist nicht mehr angemeldet. Bitte melde dich erneut an.');
    } catch {
        // Offline: keep working with the cached session.
    }
}

async function setSession(user, registrationEnabled = state.registrationEnabled) {
    const changed = state.user?.id !== user?.id;
    state.user = user;
    state.registrationEnabled = registrationEnabled;
    await storage.setCache('session', { user, registrationEnabled });
    if (changed) {
        state.overview = null;
        if (state.open && !state.open.token) state.open = null;
        connectEvents();
    }
    emit();
    flush();
}

export async function authenticate(kind, credentials) {
    const { user } = await api('POST', `/api/auth/${kind}`, credentials);
    // Make sure that the browser really keeps the cookie before pretending to be signed in.
    const session = await api('GET', '/api/session');
    if (session.user?.id !== user.id) {
        throw new ApiError('Dein Browser hat das Anmelde-Cookie nicht gespeichert. Bitte erlaube Cookies für diese Seite und versuche es erneut.');
    }
    sessionGeneration++;
    await setSession(user);
    tellTabs('session');
}

export async function changeDisplayName(displayName) {
    const { user } = await api('PATCH', '/api/auth/profile', { displayName });
    sessionGeneration++; // an answer that is still on its way has the old name
    await setSession(user);
    refreshAll();
    tellTabs('session');
}

/** Signing out needs the server, otherwise the session would stay valid there. */
export async function logout() {
    await api('POST', '/api/auth/logout');
    sessionGeneration++;
    for (const op of ownOps()) await storage.deleteOp(op.seq);
    await storage.clearCache();
    state.ops = await storage.allOps();
    await setSession(null);
    tellTabs('session');
}

// --- Outbox ---------------------------------------------------------------

const ownerId = () => state.user?.id ?? null;
const isPending = (op) => op.status !== 'failed';
const isMine = (op) => op.owner === GUEST || op.owner === ownerId();
export const ownOps = () => state.ops.filter((op) => op.owner === ownerId());
export const pendingCount = () => state.ops.filter((op) => isMine(op) && isPending(op)).length;
export const failedOps = () => state.ops.filter((op) => isMine(op) && !isPending(op));
export const storageIsPersistent = () => storage?.persistent ?? true;

/** Records a change, shows it immediately and sends it as soon as possible. */
export async function enqueue(op) {
    const entry = { owner: op.token ? GUEST : ownerId(), createdAt: Date.now(), attempts: 0, status: 'pending', ...op };
    entry.seq = await storage.addOp(entry);
    state.ops = [...state.ops, entry];
    emit();
    tellTabs('ops');
    flush();
}

export async function discardOp(op) {
    await storage.deleteOp(op.seq);
    state.ops = state.ops.filter((o) => o.seq !== op.seq);
    emit();
    tellTabs('ops');
}

let flushing = false;
let flushAgain = false;
let retryTimer;
let retryDelay = RETRY_MIN;

/** Only one tab sends at a time. Without Web Locks (plain HTTP) repeating a request is harmless. */
const exclusively = (fn) => (navigator.locks ? navigator.locks.request('ezchecklist-outbox', fn) : fn());

export async function flush() {
    if (flushing) { flushAgain = true; return; }
    flushing = true;
    clearTimeout(retryTimer);
    try {
        await exclusively(sendPending);
    } catch (err) {
        console.error('Outbox:', err);
        scheduleRetry();
    } finally {
        flushing = false;
        if (flushAgain) { flushAgain = false; flush(); }
    }
}

function scheduleRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(flush, retryDelay);
    retryDelay = Math.min(retryDelay * 2, RETRY_MAX);
}

async function sendPending() {
    for (;;) {
        // Read from storage, another tab may have sent something in the meantime.
        state.ops = await storage.allOps();
        const op = state.ops.find((o) => isPending(o) && isMine(o));
        if (!op) { emit(); return; }
        const { method, path, body } = toRequest(op);
        try {
            const result = await api(method, path, body);
            retryDelay = RETRY_MIN;
            confirmOnOpenList(op, result);
            await storage.deleteOp(op.seq);
            state.ops = state.ops.filter((o) => o.seq !== op.seq);
            emit();
            tellTabs('ops');
        } catch (err) {
            if (!(await handleSendError(op, err))) return;
        }
    }
}

/** Returns true if the next operation can be sent. */
async function handleSendError(op, err) {
    const action = classifyError(op, err);
    if (action === 'retry') {
        if (err.status === 500) await storage.putOp({ ...op, attempts: (op.attempts ?? 0) + 1 });
        emit();
        scheduleRetry();
        return false;
    }
    if (action === 'login') {
        loadSession();
        return false;
    }
    if (action === 'drop') {
        await storage.deleteOp(op.seq);
        if (op.label) notice(`„${op.label}“ wurde inzwischen von jemand anderem gelöscht.`);
    } else {
        const failed = { ...op, status: 'failed', error: { code: err.code, message: err.message, item: err.details?.item } };
        if (op.type === 'create') {
            const { changes, deleted, remove } = foldIntoCreate(op, state.ops);
            for (const seq of remove) await storage.deleteOp(seq);
            failed.changes = changes;
            if (deleted) await storage.deleteOp(op.seq);
            else await storage.putOp(failed);
        } else {
            await storage.putOp(failed);
        }
    }
    state.ops = await storage.allOps();
    emit();
    tellTabs('ops');
    refreshOpenList();
    return true;
}

function confirmOnOpenList(op, { item, version }) {
    const open = state.open;
    if (!open?.server || (op.token ? open.token !== op.token : open.id !== op.listId)) return;
    open.minVersion = Math.max(open.minVersion, version);
    open.server = { ...open.server, items: confirmOp(open.server.items, op, item) };
}

// --- Overview -------------------------------------------------------------

const overviewKey = () => `lists:${ownerId()}`;

export const refreshOverview = coalesce(async () => {
    const id = ownerId();
    if (!id) return;
    if (!state.overview) {
        const cached = await storage.getCache(overviewKey());
        if (cached && !state.overview && ownerId() === id) { state.overview = cached; emit(); }
    }
    try {
        const result = await api('GET', '/api/lists');
        if (ownerId() !== id) return;
        state.overview = result;
        state.overviewError = null;
        await storage.setCache(overviewKey(), result);
    } catch (err) {
        if (err.status === 401) loadSession();
        state.overviewError = err;
    }
    emit();
});

// --- Opened list ----------------------------------------------------------

const listKey = (open) => `list:${open.token ? GUEST : ownerId()}:${open.token ?? open.id}`;

/** ref: { id } or { token } */
export async function openList(ref) {
    const open = { id: ref.id ?? null, token: ref.token ?? null, server: null, minVersion: 0, gone: null, error: null };
    const reconnect = (state.open?.token ?? null) !== open.token;
    state.open = open;
    if (reconnect) connectEvents();
    const cached = await storage.getCache(listKey(open));
    if (state.open === open && cached && !open.server) {
        open.server = cached;
        open.id = cached.id;
        emit();
    }
    refreshOpenList();
}

export function closeList() {
    const hadToken = state.open?.token;
    state.open = null;
    if (hadToken) connectEvents();
}

export const refreshOpenList = coalesce(async () => {
    const open = state.open;
    if (!open) return;
    try {
        const { list } = await api('GET', open.token ? `/api/shared/${open.token}` : `/api/lists/${open.id}`);
        if (state.open !== open) return;
        // An answer older than a change that has been confirmed already must not hide that change.
        if (list.version < open.minVersion) { setTimeout(refreshOpenList, 200); return; }
        setOpenList(list);
        open.error = null;
        open.gone = null;
    } catch (err) {
        if (state.open !== open) return;
        if (err.status === 404) {
            open.gone = err;
            await storage.deleteCache(listKey(open));
        } else if (err.status === 401) {
            loadSession();
        }
        open.error = err;
    }
    emit();
});

/** Takes over a list returned by the server, e.g. after editing its name. */
export function setOpenList(list) {
    const open = state.open;
    if (!open || (open.id && open.id !== list.id)) return;
    open.id = list.id;
    open.server = list;
    open.minVersion = Math.max(open.minVersion, list.version);
    storage.setCache(listKey(open), list).catch(() => {});
    emit();
}

const opsOf = (open) => state.ops.filter((op) => (open.token ? op.token === open.token : !op.token && op.listId === open.id && op.owner === ownerId()));

/** Items including own pending changes. Those of a group that no longer exists count as ungrouped. */
export function visibleItems() {
    const list = state.open?.server;
    if (!list) return [];
    const groups = new Set(list.groups?.map((g) => g.id));
    const me = state.open.token ? null : state.user?.displayName ?? '';
    return applyOps(list.items, opsOf(state.open), me).map((i) => (!i.groupId || groups.has(i.groupId) ? i : { ...i, groupId: null }));
}

/** Runs fn at most once at a time. Calls during a run lead to exactly one more run. */
function coalesce(fn) {
    let running = false;
    let again = false;
    return async () => {
        if (running) { again = true; return; }
        running = true;
        try {
            do { again = false; await fn(); } while (again);
        } finally {
            running = false;
        }
    };
}

function refreshAll() {
    refreshOverview();
    refreshOpenList();
}

// --- Live updates ---------------------------------------------------------

let events;
let eventsTimer;
let eventsDelay = RETRY_MIN;

function connectEvents() {
    clearTimeout(eventsTimer);
    events?.close();
    events = null;
    const token = state.open?.token;
    if (!state.user && !token) return;
    const source = new EventSource(token ? `/api/events?share=${encodeURIComponent(token)}` : '/api/events');
    events = source;
    source.addEventListener('ready', () => {
        eventsDelay = RETRY_MIN;
        // Something may have changed while we were not connected.
        refreshAll();
        flush();
    });
    source.addEventListener('list', ({ data }) => {
        const { id, version } = JSON.parse(data);
        refreshOverview();
        const open = state.open;
        if (open?.id === id && (version === null || version > (open.server?.version ?? 0))) refreshOpenList();
    });
    // Only administrators get this: a list changed that they are not a part of.
    source.addEventListener('foreign-list', ({ data }) => {
        if (state.open?.id === JSON.parse(data).id) refreshOpenList();
    });
    // Somebody whose name is shown in a visible list, or this account on another device, has a new display name.
    source.addEventListener('names', () => {
        loadSession();
        refreshAll();
    });
    source.addEventListener('error', () => {
        // After network errors the browser reconnects by itself, after HTTP errors it gives up.
        if (source.readyState !== EventSource.CLOSED || events !== source) return;
        eventsTimer = setTimeout(connectEvents, eventsDelay);
        eventsDelay = Math.min(eventsDelay * 2, RETRY_MAX);
    });
}

onReachability((reachable) => {
    if (state.online === reachable) return;
    state.online = reachable;
    emit();
    if (reachable) { retryDelay = RETRY_MIN; flush(); }
});

window.addEventListener('online', () => {
    retryDelay = RETRY_MIN;
    connectEvents();
    loadSession();
    refreshAll();
    flush();
});
window.addEventListener('offline', () => { state.online = false; emit(); });

let hiddenSince = 0;
document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenSince = Date.now(); return; }
    // iOS cuts connections of apps in the background without telling them.
    if (Date.now() - hiddenSince > 5000) connectEvents();
    loadSession();
    refreshAll();
    retryDelay = RETRY_MIN;
    flush();
});

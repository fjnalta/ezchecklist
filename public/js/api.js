const TIMEOUT_MS = 15000;

/** status is undefined if the server could not be reached. */
export class ApiError extends Error {
    constructor(message, { status, code, details = {} } = {}) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }

    get unreachable() {
        return this.status === undefined || (this.status > 500 && this.status < 600);
    }
}

const listeners = new Set();
/** Reports after every request whether the server was reachable. */
export const onReachability = (fn) => listeners.add(fn);
const report = (reachable) => listeners.forEach((fn) => fn(reachable));

export async function api(method, path, body) {
    let res;
    let data = null;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
        res = await fetch(path, {
            method,
            credentials: 'same-origin',
            cache: 'no-store',
            signal: abort.signal,
            headers: { 'X-Requested-With': 'ezChecklist', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        if (text) {
            try { data = JSON.parse(text); } catch { /* e.g. an error page of the proxy */ }
        }
    } catch {
        report(false);
        throw new ApiError('Keine Verbindung zum Server.');
    } finally {
        clearTimeout(timer);
    }
    if (res.ok && (data || res.status === 204)) {
        report(true);
        return data;
    }
    // Success without JSON comes from a captive portal or proxy, not from our server.
    if (res.ok) {
        report(false);
        throw new ApiError('Keine Verbindung zum Server.');
    }
    const { code, message, ...details } = data?.error ?? {};
    const err = new ApiError(message ?? 'Der Server ist gerade nicht erreichbar.', { status: res.status, code, details });
    report(!err.unreachable);
    throw err;
}

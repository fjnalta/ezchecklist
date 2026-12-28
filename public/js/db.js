/**
 * Small IndexedDB wrapper: "cache" keeps the last known state for offline use,
 * "outbox" keeps changes that the server has not confirmed yet. If IndexedDB is
 * unavailable (some private modes), an in-memory fallback is used.
 */
const NAME = 'ezchecklist';
let opening;

function open() {
    opening ??= new Promise((resolve, reject) => {
        const req = indexedDB.open(NAME, 1);
        req.onupgradeneeded = () => {
            req.result.createObjectStore('cache');
            req.result.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
        };
        req.onsuccess = () => {
            const db = req.result;
            // iOS closes connections of suspended apps, the next access has to reopen it.
            db.onclose = () => { opening = undefined; };
            db.onversionchange = () => { db.close(); opening = undefined; };
            resolve(db);
        };
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('IndexedDB blocked'));
    }).catch((err) => { opening = undefined; throw err; });
    return opening;
}

async function run(store, mode, action, retry = true) {
    try {
        const db = await open();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(store, mode);
            const req = action(tx.objectStore(store));
            tx.oncomplete = () => resolve(req.result);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        });
    } catch (err) {
        if (retry && err?.name === 'InvalidStateError') {
            opening = undefined;
            return run(store, mode, action, false);
        }
        throw err;
    }
}

const persistent = {
    persistent: true,
    getCache: (key) => run('cache', 'readonly', (s) => s.get(key)),
    setCache: (key, value) => run('cache', 'readwrite', (s) => s.put(value, key)),
    deleteCache: (key) => run('cache', 'readwrite', (s) => s.delete(key)),
    clearCache: () => run('cache', 'readwrite', (s) => s.clear()),
    allOps: () => run('outbox', 'readonly', (s) => s.getAll()),
    addOp: (op) => run('outbox', 'readwrite', (s) => s.add(op)),
    putOp: (op) => run('outbox', 'readwrite', (s) => s.put(op)),
    deleteOp: (seq) => run('outbox', 'readwrite', (s) => s.delete(seq)),
};

function inMemory() {
    const cache = new Map();
    const ops = new Map();
    let next = 1;
    return {
        persistent: false,
        getCache: async (key) => cache.get(key),
        setCache: async (key, value) => { cache.set(key, value); },
        deleteCache: async (key) => { cache.delete(key); },
        clearCache: async () => { cache.clear(); },
        allOps: async () => [...ops.values()],
        addOp: async (op) => { const seq = next++; ops.set(seq, { ...op, seq }); return seq; },
        putOp: async (op) => { ops.set(op.seq, op); },
        deleteOp: async (seq) => { ops.delete(seq); },
    };
}

export async function openStorage() {
    try {
        await persistent.allOps();
        return persistent;
    } catch {
        return inMemory();
    }
}

/*
 * Makes the user interface available offline. The server fills in both
 * placeholders (see src/app.js), so every change to a file leads to a new
 * version. List data is never cached here, IndexedDB takes care of that
 * (see js/store.js).
 */
const VERSION = '__VERSION__';
const ASSETS = ['__ASSETS__'];
const PREFIX = 'ezchecklist-';
const CACHE = PREFIX + VERSION;

self.addEventListener('install', (event) => {
    // All or nothing: a half-loaded version must never become active.
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        for (const key of await caches.keys()) {
            if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
        }
        await self.clients.claim();
    })());
});

self.addEventListener('message', (event) => {
    if (event.data === 'activate') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api/') || url.pathname === '/healthz' || url.pathname === '/sw.js') return;

    const key = request.mode === 'navigate' ? '/' : url.pathname;
    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        return (await cache.match(key)) ?? fetch(request);
    })());
});

// Network-first for pages (so PHP edits show), cache-first for static assets.
// Registered as /sw.js?v=<deploy hash>: a new hash is a new worker, which gets a fresh cache and drops the old one.
const CACHE = 'random-tools-' + (new URL(location.href).searchParams.get('v') || 'dev');
// Only the shell; tool pages are cached as they're visited (network-first below).
// How long a page waits on the network before a cached copy is shown instead.
const NETWORK_WAIT_MS = 4000;
const PRECACHE = ['/', '/manifest.json', '/favicon.svg'];

// Colors below are literals (the worker has no access to app.css); keep in sync with :root in src/assets/input.css.
// A page that was never visited while online: say so, rather than silently showing the home page.
function offlineFallback() {
    return new Response(
        '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>Offline</title><body style="background:#101923;color:#afbdca;font:16px system-ui;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center">' +
        '<div><h1 style="color:#f4f2ec;font-size:1.25rem">You\'re offline</h1>' +
        '<p>This tool hasn\'t been opened on this device yet, so it isn\'t saved for offline use.</p>' +
        '<p><a href="/" style="color:#ffad79">Back to home</a></p></div>',
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

self.addEventListener('install', e => {
    e.waitUntil(caches.open(CACHE).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
    e.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', e => {
    const req = e.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    const sameOrigin = url.origin === location.origin;
    // Storyvoice job polls and MP3s must always hit the network.
    if (url.pathname.startsWith('/storyvoice/')) return;
    if (!sameOrigin) return;

    // Versioned static assets (?v=): fonts, css/js, images, and /assets/*.json (e.g. words.json). Not /manifest.json.
    const isStatic = /\.(css|js|png|svg|woff2?)$/.test(url.pathname) || /^\/assets\/.+\.json$/.test(url.pathname);
    if (isStatic && url.pathname !== '/sw.js') {
        e.respondWith(
            caches.match(req).then(hit => hit || fetch(req).then(res => {
                if (res.ok) {
                    const copy = res.clone();
                    // Replace older ?v= versions of our own files instead of accumulating them.
                    caches.open(CACHE).then(c =>
                        c.delete(req, { ignoreSearch: true }).then(() => c.put(req, copy)));
                }
                return res;
            }).catch(() => caches.match(req, { ignoreSearch: true }))) // older ?v= copy beats no styles
        );
        return;
    }

    // Pages: network-first, but on a slow connection a cached copy wins after NETWORK_WAIT_MS.
    // The network fetch keeps going and refreshes the cache whenever it finishes.
    const network = fetch(req).then(res => {
        if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
    });
    e.waitUntil(network.catch(() => {}));
    e.respondWith(
        caches.match(req, { ignoreSearch: true }).then(hit => {
            if (!hit) {
                return network.catch(() => req.mode === 'navigate' ? offlineFallback() : Response.error());
            }
            const slow = new Promise(resolve => setTimeout(() => resolve(hit), NETWORK_WAIT_MS));
            return Promise.race([network, slow]).catch(() => hit);
        })
    );
});

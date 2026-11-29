/* Offline support: everything the app needs is cached on first visit.
   Every release: raise VERSION here AND in app.js (shown in the app's footer): 0.2.0, 0.2.1, 0.2.2 ... Bump DATA only when files in data/ change,
   so phones don't re-download the 15 MB dictionary for every app update. */
const VERSION = '0.2.13';
const V = 'lector-v' + VERSION;
const DATA = 'lector-data-v1';
const APP = ['./', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
  'vendor/pdf.min.js', 'vendor/pdf.worker.min.js', 'vendor/jszip.min.js', 'shelf/index.json'];
const DATA_FILES = ['data/dict.json', 'data/forms.json', 'data/freq.json'];
self.addEventListener('install', e => {
  e.waitUntil(Promise.all([
    caches.open(V).then(c => c.addAll(APP.map(u => new Request(u, {cache: 'reload'})))),
    caches.open(DATA).then(async c => { for (const u of DATA_FILES) if (!(await c.match(u))) await c.add(u); })
  ]).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== DATA).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(caches.match(e.request, {ignoreSearch: true}).then(hit => hit || fetch(e.request).then(r => {
    if (r.ok) { const cp = r.clone(); caches.open(u.pathname.includes('/data/') ? DATA : V).then(c => c.put(e.request, cp)); }
    return r;
  }).catch(() => e.request.mode === 'navigate' ? caches.match('index.html') : Response.error())));
});

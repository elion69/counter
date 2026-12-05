// Offline cache for Counter. Lives at /counter/ so it never controls the Interval Timer, and vice versa.
// The event database (IndexedDB) is separate from this cache and is never touched by updates.
const CACHE = 'counter-v11';
const scope = new URL('./', self.location).href;
const SHELL = ['./', './index.html', './manifest.webmanifest', './favicon.svg', './icons/counter-icon-v2-192.png', './icons/counter-icon-v2-512.png', './icons/counter-icon-v2-maskable-512.png', './icons/badge-96.png'].map((p) => new URL(p, scope).href);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('counter-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(scope)) return; // ledger POSTs and other sites pass straight through
  if (req.mode === 'navigate') {
    // Network first so updates show up; the cached page when offline.
    event.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(new URL('./', scope).href, copy));
        return res;
      }).catch(() => caches.match(new URL('./', scope).href).then((r) => r || caches.match(new URL('./index.html', scope).href))),
    );
    return;
  }
  // Built files have hashed names: cache first, then keep them.
  event.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })),
  );
});

// Tapping the tray notification brings the app back (or opens it if it was closed).
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || self.registration.scope;
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of list) {
      if (client.url.startsWith(self.registration.scope) && 'focus' in client) {
        client.postMessage({ type: 'tray-tapped' });
        return client.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});

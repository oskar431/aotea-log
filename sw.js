/**
 * Offline-first service worker.
 *
 * Cache-first for everything, because this app must work with no reception at
 * all and none of its assets change during a session. A stale shell that runs
 * beats a fresh one that cannot load.
 */
const CACHE = 'aotea-log-v2';
const ASSETS = [
  './', './index.html', './app.js', './db.js', './conditions.js',
  './manifest.json', './icon.svg',
  './data/marsden-point-2026.csv',
  './lib/almanac.js', './lib/astro.js', './lib/features.js',
  './lib/parseLinz.js', './lib/ports.js', './lib/types.js',
  './lib/log/session.js', './lib/log/types.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request).then((hit) =>
      hit || fetch(e.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        return res;
      }).catch(() => hit),
    ),
  );
});

/**
 * Offline-first service worker.
 *
 * Cache-first for app assets. The Open-Meteo API is deliberately NOT cached
 * here — weather caching lives in IndexedDB where it carries a timestamp and
 * can be reported as stale, rather than silently serving old data.
 */
const CACHE = 'aotea-v13';
const ASSETS = [
  './', './index.html', './app.js', './db.js', './weather.js', './spots.js',
  './planner.js', './outlook.js', './map.js', './sides.js', './island.js', './manifest.json', './icon.svg',
  './data/marsden-point-2026.csv',
  './lib/almanac.js', './lib/astro.js', './lib/features.js', './lib/parseLinz.js',
  './lib/ports.js', './lib/types.js', './lib/scoring.js', './lib/species.js', './lib/exposure.js',
  './lib/log/session.js', './lib/log/types.js', './bathymetry.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((k) => Promise.all(k.filter((x) => x !== CACHE).map((x) => caches.delete(x))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.hostname.includes('open-meteo.com')) return; // always live or IDB cache
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});

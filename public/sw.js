// Keeps the app's own files on the device so it opens fast once installed.
// Routing, address search and map tiles always go to the network.

const VERSION = 'loop-builder-v44';
const SHELL = [
  '/',
  '/index.html',
  '/style.css',
  '/fonts/barlow-condensed-latin-700-normal.woff2',
  '/fonts/barlow-condensed-latin-800-normal.woff2',
  '/fonts/barlow-latin-500-normal.woff2',
  '/fonts/barlow-latin-600-normal.woff2',
  '/fonts/barlow-latin-700-normal.woff2',
  '/app.js',
  '/lib/geo.js',
  '/lib/gpx.js',
  '/lib/quality.js',
  '/lib/legs.js',
  '/lib/spurs.js',
  '/lib/hops.js',
  '/lib/pieces.js',
  '/vendor/leaflet.js',
  '/vendor/leaflet.css',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/demo/loop-3.5.json', // the tour's loop
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  // Network first so updates show up right away, cached copy when offline.
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});

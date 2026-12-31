/* Mary Royal School — minimal shell-only service worker (v2 frontend).
   Caches only the static app shell assets so the app opens instantly and shows a
   friendly offline notice when the network is gone. It never caches HTML pages,
   JSON API responses, POST requests, uploads or any school data. */
const CACHE_NAME = 'mrs-shell-v2-2';
const SHELL_ASSETS = [
  '/static/v2/css/tokens.css',
  '/static/v2/css/app.css',
  '/static/v2/js/app.js',
  '/static/v2/icons.svg',
  '/static/v2/manifest.webmanifest',
  '/static/v2/offline.html',
  '/static/v2/img/icon-192.png',
  '/static/v2/img/icon-512.png',
  '/static/img/logo-sm.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('mrs-shell-') && key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

function isShellAsset(url) {
  return SHELL_ASSETS.indexOf(url.pathname) !== -1;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigations: always network-first (fresh, authenticated HTML). Offline → static notice.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match('/static/v2/offline.html').then(response => response || Response.error()))
    );
    return;
  }

  // Prefer the current asset version. Cached assets are an offline fallback.
  if (!isShellAsset(url)) return;
  event.respondWith(
    caches.open(CACHE_NAME).then(cache => fetch(request).then(response => {
      if (response && response.ok) event.waitUntil(cache.put(request, response.clone()));
      return response;
    }).catch(async () => {
      const cached = await cache.match(request) || await cache.match(url.pathname);
      return cached || Response.error();
    }))
  );
});

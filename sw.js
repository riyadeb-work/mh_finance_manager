const CACHE_VERSION = 'unspent-shell-v3';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/tokens.css',
  './css/base.css',
  './css/components.css',
  './app-icons/icon-192.png',
  './app-icons/icon-512.png',
  './app-icons/icon-maskable-512.png',
  './vendor/chart.umd.min.js',
  './vendor/fonts/inter-latin-400.woff2',
  './vendor/fonts/inter-latin-500.woff2',
  './vendor/fonts/inter-latin-600.woff2',
  './vendor/fonts/inter-latin-700.woff2',
  './vendor/fonts/material-symbols-rounded.woff2',
  './js/app.js',
  './js/router.js',
  './js/core/money.js',
  './js/core/dates.js',
  './js/core/cycle.js',
  './js/core/budget.js',
  './js/core/reports.js',
  './js/core/recurrence.js',
  './js/data/db.js',
  './js/data/defaults.js',
  './js/data/repo.js',
  './js/data/migrate.js',
  './js/data/backup.js',
  './js/data/sync.js',
  './js/ui/dom.js',
  './js/ui/notifications.js',
  './js/ui/pwa-install.js',
  './js/ui/home.js',
  './js/ui/records.js',
  './js/ui/reports.js',
  './js/ui/more.js',
  './js/ui/budget-detail.js',
  './js/ui/budget-editor.js',
  './js/ui/accounts.js',
  './js/ui/plan.js',
  './js/ui/rent.js',
  './js/ui/categories.js',
  './js/ui/settings.js',
  './js/ui/components/toast.js',
  './js/ui/components/dialog.js',
  './js/ui/components/add-sheet.js',
  './js/ui/components/auth-sheet.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests: network-first with offline fallback to index.html
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((c) => c.put('./index.html', copy));
          }
          return response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Immutable vendored libraries, fonts, and app icons: cache-first for fast offline startup
  const isImmutableAsset =
    url.pathname.includes('/vendor/') || url.pathname.includes('/app-icons/');

  if (isImmutableAsset) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(request, copy));
          }
          return response;
        });
      })
    );
    return;
  }

  // App code (.js, .css, .html, .webmanifest, firebase-config.js): network-first so deploys
  // never mix fresh HTML with stale JS/CSS, falling back to cache when offline.
  event.respondWith(
    fetch(request, { cache: 'no-cache' })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((c) => c.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});

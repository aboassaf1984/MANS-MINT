// Service worker: app shell available offline; API calls always go to the network
// (the app keeps its own cache and offline queue for field work).
const VERSION = 'mm-v5';
const SHELL = [
  '/', '/index.html', '/styles.css', '/manifest.webmanifest', '/brand/logo-white.svg', '/brand/mark.svg', '/brand/favicon.svg', '/brand/icon-192.png',
  '/js/app.js', '/js/i18n.js', '/js/api.js', '/js/dom.js', '/js/state.js', '/js/offline.js',
  '/js/views/login.js', '/js/views/dashboard.js', '/js/views/requests.js', '/js/views/workorders.js', '/js/views/schedule.js',
  '/js/views/tech.js', '/js/views/assets.js', '/js/views/procurement.js', '/js/views/admin.js', '/js/views/audit.js',
  '/js/views/notifications.js', '/js/views/profile.js', '/js/views/team.js',
  '/locales/ar.json', '/locales/en.json', '/locales/ur.json',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // Stale-while-revalidate: instant from cache on weak networks, refreshed in the background.
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const key = e.request.mode === 'navigate' ? '/index.html' : e.request;
    const cached = await cache.match(key);
    // Pages: network first when online, so a new version shows at once; cache only when offline.
    if (e.request.mode === 'navigate') {
      return fetch(e.request).then((res) => { if (res.ok) cache.put(key, res.clone()); return res; }).catch(() => cached);
    }
    const network = fetch(e.request).then((res) => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    }).catch(() => cached);
    return cached || network;
  }));
});

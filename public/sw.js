// Homebase service worker: makes the site installable and keeps the shell and recently seen
// pages available if the server is briefly unreachable. Bump VERSION when shell files change.
const VERSION = 'hb-v2';
const SHELL = [
  '/', '/css/app.css', '/js/app.js', '/js/dom.js', '/js/admin.js', '/js/edit.js', '/js/theme.js', '/js/looks.js', '/js/effects.js',
  '/fonts/inter-latin.woff2', '/manifest.webmanifest', '/icons-app/icon.svg', '/icons-app/icon-192.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function networkFirst(req, fallbackUrl) {
  const cache = await caches.open(VERSION);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(fallbackUrl || req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(fallbackUrl || req);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // Never cache admin calls, sign-in state, or artifact files.
  if (url.pathname.startsWith('/api/admin') || url.pathname === '/api/site' || url.pathname.startsWith('/raw/')) return;
  if (req.mode === 'navigate') { e.respondWith(networkFirst(req, '/')); return; }
  e.respondWith(networkFirst(req));
});

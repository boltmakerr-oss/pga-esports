/* PGA ESPORTS service worker: page/assets cache, API kabhi cache nahi
   (purana data na dikhe). Offline par saaf message. */
const CACHE = 'pga-esports-v1';
const ASSETS = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png',
  '/icon-512.png', '/icon-maskable-512.png', '/eagle.jpg', '/arena.webp'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks =>
    Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/')) return; /* API hamesha fresh */
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put('/index.html', copy));
      return r;
    }).catch(() => caches.match('/index.html').then(hit => hit || new Response(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<body style="background:#0a0a1a;color:#fff;font-family:sans-serif;text-align:center;padding:60px 20px">' +
      '<h2>PGA ESPORTS</h2><p>Internet band hai. Net on karke dobara kholo.</p></body>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } }))));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
    if (r.ok && url.origin === location.origin) {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
    }
    return r;
  })));
});

/* PGA ESPORTS service worker: page/assets cache, API kabhi cache nahi
   (purana data na dikhe). Offline par saaf message.
   v2 (2026-12-17): eagle logo gayab wala bug — deploy ke beech me mili
   tooti/HTML copy cache me atak gayi thi aur cache-first use har baar
   wahi deta tha. Cache version badha kar purani copy saaf, image sirf
   tab cache jab sach me image ho, aur background me fresh copy laakar
   cache khud sahi ho jata hai. */
const CACHE = 'pga-esports-v2';
const ASSETS = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png',
  '/icon-512.png', '/icon-maskable-512.png', '/eagle.jpg', '/arena.webp',
  '/eagle-640.jpg?v=2', '/arena-1024.webp?v=2'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks =>
    Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
function cacheable(req, res) {
  if (!res.ok || new URL(req.url).origin !== location.origin) return false;
  const type = (res.headers.get('content-type') || '').toLowerCase();
  /* image/audio ki jagah HTML (SPA fallback) aaye to cache kabhi mat karo */
  if (/\.(jpg|jpeg|png|webp|gif|mp3)(\?|$)/i.test(new URL(req.url).pathname + new URL(req.url).search)) {
    return type.startsWith('image/') || type.startsWith('audio/');
  }
  return true;
}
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
      '<h2>PGA ESPORTS</h2><p>No internet connection. Turn on your net and open again.</p></body>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } }))));
    return;
  }
  e.respondWith(caches.open(CACHE).then(async cache => {
    const hit = await cache.match(e.request);
    const fresh = fetch(e.request).then(r => {
      if (cacheable(e.request, r)) cache.put(e.request, r.clone());
      return r;
    }).catch(() => null);
    if (hit) {
      const type = (hit.headers.get('content-type') || '').toLowerCase();
      const isAsset = /\.(jpg|jpeg|png|webp|gif|mp3)$/i.test(url.pathname);
      if (isAsset && !type.startsWith('image/') && !type.startsWith('audio/')) {
        /* cache me tooti copy hai: phenko, network se sahi lao */
        await cache.delete(e.request);
        const r = await fresh;
        if (r) return r;
      }
      e.waitUntil(fresh); /* peeche fresh copy, agli baar sahi */
      return hit;
    }
    const r = await fresh;
    return r || Response.error();
  }));
});

/* Phone notification tap: app/page kholo ya focus karo */
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then(list => {
      for (const c of list) { if ('focus' in c) return c.focus(); }
      return clients.openWindow('/');
    }));
});

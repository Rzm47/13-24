/* Service worker : le jeu s'installe sur l'écran d'accueil et l'interface se charge même hors ligne.
   Stratégie : réseau d'abord (les mises à jour arrivent tout de suite), cache en secours. */
const CACHE = 'c1324-v2';
const SHELL = ['/', '/css/style.css', '/js/rules.js', '/js/i18n.js', '/js/cards.js', '/js/rack.js', '/js/app.js', '/manifest.webmanifest', '/icons/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== location.origin || u.pathname === '/ws' || u.pathname === '/healthz') return;
  const isJoin = u.pathname.startsWith('/join/');
  e.respondWith(
    fetch(r)
      .then((res) => {
        if (res.ok && !isJoin) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(r, copy)); }
        return res;
      })
      .catch(() => caches.match(isJoin ? '/' : r).then((m) => m || caches.match('/')))
  );
});

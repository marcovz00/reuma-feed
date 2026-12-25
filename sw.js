// Service worker: l'app si apre anche offline, e notifiche (Web Push).
const CACHE = 'newsrheum-v4';
const SHELL = [
  './', './index.html', './manifest.webmanifest', './icons/icon-192.png', './icons/icon.svg',
  './fonts/atkinson-next-latin-v2.woff2', './fonts/spectral-latin-500.woff2', './fonts/spectral-latin-600.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  // «rw-data»: la copia dei dati che tiene l'app (index.html), per leggere senza rete
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== 'rw-data').map((k) => caches.delete(k)))));
  self.clients.claim();
});

// Prima la rete (interfaccia sempre aggiornata), poi la copia salvata se si è offline.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const key = url.origin + url.pathname;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(key, copy));
        }
        return res;
      })
      .catch(() => caches.match(key).then((r) => r || caches.match('./index.html')))
  );
});

// Notifiche (Highlights del lunedì, articoli nuovi degli autori seguiti): il contenuto arriva cifrato
// dal servizio NewsRheum (api/src/notifiche.js) e il browser lo decifra prima di passarlo qui.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'NewsRheum', {
    body: d.body || '', tag: d.tag || 'newsrheum', lang: d.lang || 'en',
    icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', data: { tab: d.link || 'feed' },
  }));
});

// Tocco sulla notifica: apre NewsRheum sulla sezione giusta (se è già aperto, ci passa)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const tab = e.notification.data?.tab || 'feed';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find((c) => c.url.startsWith(self.registration.scope));
    if (w) {
      w.postMessage({ tab });
      return w.focus().catch(() => {});
    }
    return self.clients.openWindow(new URL('./#tab=' + tab, self.registration.scope).href);
  })());
});

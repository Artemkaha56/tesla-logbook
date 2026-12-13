/* Offline support: the app files are cached; the network is tried first so updates show up at once.
   Requests to Supabase and AI services are never cached. */
const CACHE = 'tl-v2';
const CORE = [
  './', 'index.html', 'config.js', 'api.js', 'app-pwa.js', 'i18n-pwa.js', 'vendor/supabase.js',
  'fonts/archivo.css', 'fonts/archivo-latin-wdth-normal.woff2', 'fonts/archivo-latin-ext-wdth-normal.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'manifest.webmanifest', 'privacy.html',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  );
});

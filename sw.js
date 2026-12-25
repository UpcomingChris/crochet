// Service worker: lets the app open with no internet.
// App files: try the network first (so updates show up), fall back to the saved copy.
// PDF viewer and typeface (from the CDN): saved once, then used from the cache.
const CACHE = 'crochet-1.6'; // keep in step with VERSION in app.js
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'db.js', 'tidy.js', 'files.js', 'pages.js', 'shots.js', 'merge.js', 'sync.js', 'manifest.webmanifest', 'icon.svg', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png'];
const FROM_CDN = [
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs',
  'https://cdn.jsdelivr.net/npm/@fontsource/lexend@5/files/lexend-latin-400-normal.woff2',
  'https://cdn.jsdelivr.net/npm/@fontsource/lexend@5/files/lexend-latin-700-normal.woff2',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(async c => {
    await c.addAll(SHELL);
    await c.addAll(FROM_CDN).catch(() => {}); // fine if offline right now
  }));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('crochet-') && k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (u.origin === location.origin) {
    e.respondWith(appFile(e.request));
  } else if (u.hostname === 'cdn.jsdelivr.net') {
    e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(res => {
      if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); }
      return res;
    })));
  }
});

// Newest copy from the internet, but don't keep her waiting on a weak signal: after 4 seconds use the saved one.
async function appFile(req) {
  const saved = await caches.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' ? await caches.match('index.html') : null);
  const fresh = fetch(req, { cache: 'no-cache' }).then(r => {
    if (r.ok && !new URL(req.url).search) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(req, cp)); } // never keep addresses with a sign-in code in
    return r;
  });
  if (!saved) return fresh;
  return Promise.race([fresh.then(r => r.ok ? r : saved).catch(() => saved), new Promise(r => setTimeout(r, 4000, saved))]);
}

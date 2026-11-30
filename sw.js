// sw.js: makes HopUp open with no internet, and keeps a copy of the pose AI files
// (from cdn.jsdelivr.net and storage.googleapis.com) so the hop check works offline.
const SHELL = 'hopup-shell-v3';
const CDN = 'hopup-cdn-v1';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'hop.js', 'sounds.js', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
const CDN_HOSTS = ['cdn.jsdelivr.net', 'storage.googleapis.com'];
// Same versions as app.js. Fetched at install so the hop check also works after a reopen with no internet.
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const CDN_FILES = [`${MP}/vision_bundle.mjs`, `${MP}/wasm/vision_wasm_internal.js`, `${MP}/wasm/vision_wasm_internal.wasm`,
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task'];

self.addEventListener('install', (e) => {
  e.waitUntil(Promise.all([
    caches.open(SHELL).then((c) => c.addAll(FILES)),
    caches.open(CDN).then((c) => Promise.allSettled(CDN_FILES.map((u) => c.match(u).then((hit) => hit || c.add(u))))),
  ]).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== CDN).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (CDN_HOSTS.includes(url.hostname)) { // versioned files: cache first
    e.respondWith(caches.open(CDN).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') await c.put(req, res.clone());
      return res;
    }));
    return;
  }

  if (url.origin === self.location.origin) { // app files: network first, cache when offline
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
  }
});

// Keeps the app's own files so it opens fast and shows something offline.
// Only this site's files are stored; YouTube, Discord and GitHub are always fetched live.
const VERSION = 'dev';
const CACHE = 's44-' + VERSION;
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'lib.js', 'config.js', 'manifest.webmanifest',
  'icons/logo.png', 'icons/apple-touch-icon.png', 'fonts/Michroma-Regular.ttf', 'fonts/ShareTechMono-Regular.ttf',
  'fonts/Barlow-Regular.ttf', 'fonts/Barlow-SemiBold.ttf'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('s44-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Network first, so a new version shows right away; the copy is only for when there's no signal.
  e.respondWith(fetch(e.request)
    .then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});

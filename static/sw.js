// The worker of your own server's app. The games and the engine are on the server, so it keeps nothing but one page:
// what the installed app says when the server cannot be reached. (The public site has its own, pages/sw.js.)
const NAME = 'ahiru-offline-1'
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(NAME).then((c) => c.addAll(['offline.html', 'style.css', 'icon.svg']))) })
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  const path = new URL(e.request.url).pathname
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() => caches.match('offline.html')))
  else if (path === '/style.css' || path === '/icon.svg') e.respondWith(fetch(e.request).catch(() => caches.match(path)))
})

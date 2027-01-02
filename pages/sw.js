// The public site's worker. It does two things.
// 1. The engine needs shared memory, which browsers give only to pages sent with two special headers. GitHub Pages cannot
//    send them, so they are added here.
// 2. It keeps the whole site, so that the installed app opens at once and works offline. Each build has its own copy, and
//    a new one takes over when the app is closed or the person presses "Update".
const VERSION = '__VERSION__', FILES = ['__FILES__'] // filled in by build-pages.mjs
const NAME = `ahiru-${VERSION}`
// One file that does not arrive must not stop the worker: the engine needs it. That file is fetched again when it is used.
const keep = async () => {
  const cache = await caches.open(NAME)
  await Promise.allSettled(FILES.map(async (f) => { const r = await fetch(`${f}?v=${VERSION}`, { cache: 'no-cache' }); if (r.ok) await cache.put(f, r) }))
}
self.addEventListener('install', (e) => e.waitUntil(keep()))
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('ahiru-') && key !== NAME) await caches.delete(key)
  await self.clients.claim()
})()))
self.addEventListener('message', (e) => { if (e.data === 'update') self.skipWaiting() })
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (url.origin !== location.origin || e.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return
  e.respondWith((async () => {
    const page = e.request.mode === 'navigate' && /\/(index\.html)?$/.test(url.pathname), cache = await caches.open(NAME)
    const r = await cache.match(page ? 'index.html' : e.request, { ignoreSearch: true }) || await fetch(e.request)
    if (r.status === 0 || r.type === 'opaqueredirect') return r
    const headers = new Headers(r.headers)
    headers.set('Cross-Origin-Opener-Policy', 'same-origin')
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp')
    headers.set('Cross-Origin-Resource-Policy', 'same-origin')
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers })
  })())
})

// The engine needs shared memory, which browsers give only to pages sent with these two headers. GitHub Pages cannot
// send them, so this worker adds them to the site's own files. It keeps no copies.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).origin !== location.origin) return
  e.respondWith(fetch(e.request).then((r) => {
    if (r.status === 0 || r.type === 'opaqueredirect') return r
    const headers = new Headers(r.headers)
    headers.set('Cross-Origin-Opener-Policy', 'same-origin')
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp')
    headers.set('Cross-Origin-Resource-Policy', 'same-origin')
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers })
  }))
})

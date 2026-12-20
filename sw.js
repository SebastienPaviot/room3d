// Adds the isolation headers that GitHub Pages does not let you configure.
// Caches nothing and leaves other sites alone.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(fetch(r).then(x => {
    if (!x.ok) return x;
    const h = new Headers(x.headers);
    h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response(x.body, { status: x.status, statusText: x.statusText, headers: h });
  }));
});

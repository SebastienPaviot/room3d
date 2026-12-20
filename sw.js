// Ajoute les en-tetes d'isolation que GitHub Pages ne permet pas de configurer.
// Ne met rien en cache et ne touche pas aux autres sites.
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

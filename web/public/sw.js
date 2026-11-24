// Registered only in a secure context (HTTPS with a certificate the browser trusts).
// Caches the static app shell so the UI opens instantly; API and live data always go to the network.
const CACHE = "ytmr-shell-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/socket.io/") || url.pathname.startsWith("/admin")) return;

  if (url.pathname.startsWith("/assets/")) {
    // Hashed, immutable files: cache first.
    event.respondWith(
      caches.match(event.request).then(
        hit =>
          hit ||
          fetch(event.request).then(res => {
            if (res.ok) caches.open(CACHE).then(c => c.put(event.request, res.clone()));
            return res;
          }),
      ),
    );
    return;
  }
  // Everything else (index.html, icons): network first, cache as fallback.
  event.respondWith(
    fetch(event.request)
      .then(res => {
        if (res.ok) caches.open(CACHE).then(c => c.put(event.request, res.clone()));
        return res;
      })
      .catch(() => caches.match(event.request).then(hit => hit || Response.error())),
  );
});

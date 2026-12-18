// VERSION and FILES are generated from the production build.
const prefix = "url-keep-shell-";
const cacheName = prefix + VERSION;
const assets = new Set(FILES);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      // Install every route and control together. Recordings and private data stay separate.
      await cache.addAll(FILES.map((path) =>
        new Request(path, { cache: path.startsWith("/assets/") ? "default" : "reload" })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    url.pathname === "/player.html" ||
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/") ||
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    request.headers.has("Authorization")
  )
    return;

  const navigation = request.mode === "navigate";
  const path = navigation ? "/index.html" : url.pathname;
  if (!assets.has(path)) return;
  event.respondWith(
    (async () => {
      // Navigation uses the installed build. Registration checks for a new worker independently.
      try {
        const cache = await caches.open(cacheName);
        const cached = await cache.match(path);
        if (cached) return cached;
      } catch {
        // A browser under storage pressure can evict or disable Cache Storage.
      }
      return fetch(request);
    })(),
  );
});

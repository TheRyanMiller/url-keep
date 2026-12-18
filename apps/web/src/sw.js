// VERSION and FILES are generated from the production build.
const prefix = "url-keep-shell-";
const cacheName = prefix + VERSION;
const assets = new Set(FILES);

async function otherShells() {
  return (await caches.keys()).filter(key => key.startsWith(prefix) && key !== cacheName).reverse();
}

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
      // skipWaiting can take over an open reader before its first visit to another
      // screen. Retain one complete previous build for those content-hashed imports.
      const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      let keepPrevious = tabs.length > 0;
      for (const key of await otherShells()) {
        if (keepPrevious && await caches.match("/index.html", { cacheName: key })) {
          keepPrevious = false;
          continue;
        }
        await caches.delete(key);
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
  const previous = !assets.has(path);
  if (previous && !/^\/assets\/[\w.-]+-[\w-]+\.(js|css)$/.test(path)) return;
  event.respondWith(
    (async () => {
      // Navigation uses the installed build. Registration checks for a new worker independently.
      try {
        for (const key of previous ? await otherShells() : [cacheName]) {
          const cached = await caches.match(path, { cacheName: key });
          if (cached) return cached;
        }
      } catch {
        // A browser under storage pressure can evict or disable Cache Storage.
      }
      return fetch(request);
    })(),
  );
});

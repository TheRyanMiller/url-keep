// VERSION and FILES are generated from the production build.
const prefix = "url-keep-shell-";
const cacheName = prefix + VERSION;
const assets = new Set(FILES);
const audio = FILES.filter((path) =>
  /^\/assets\/(ArticleAudio|OfflineAudioSettings|offline-audio)-/.test(path),
);
const core = FILES.filter((path) => !audio.includes(path));
self.addEventListener("message", (event) => {
  if (event.data !== "cache-audio-controls") return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      for (const path of audio) if (!(await cache.match(path))) await cache.add(path);
    })().catch(() => {}),
  );
});

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      await cache.addAll(core.map((path) => new Request(path, { cache: "reload" })));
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
      // A reload should pick up the current reader even while its worker is installing.
      // Keep the previous complete build available for offline use.
      if (navigation) {
        try {
          const page = await fetch("/index.html", {
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(3000),
          });
          if (page.ok && page.headers.get("content-type")?.startsWith("text/html")) return page;
        } catch {
          // Offline or unreachable. Use the installed reader below.
        }
      }
      const cache = await caches.open(cacheName);
      return (await cache.match(path)) ?? fetch(request);
    })(),
  );
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

function worker() {
  const handlers = new Map<string, (event: unknown) => void>();
  const match = vi.fn().mockResolvedValue("cached");
  const fetch = vi.fn().mockRejectedValue(new TypeError("offline"));
  const addAll = vi.fn().mockResolvedValue(undefined);
  const skipWaiting = vi.fn();
  const matchAll = vi.fn().mockResolvedValue([]);
  const caches = {
    open: vi.fn(async () => ({ addAll })),
    match,
    keys: vi.fn().mockResolvedValue(["url-keep-shell-old", "url-keep-shell-new", "url-keep-audio"]),
    delete: vi.fn(),
  };
  const origin = "https://app.example";
  runInNewContext(readFileSync(resolve(import.meta.dirname, "sw.js"), "utf8"), {
    self: {
      location: { origin },
      clients: { claim: vi.fn(), matchAll },
      skipWaiting,
      addEventListener: handlers.set.bind(handlers),
    },
    caches,
    fetch,
    AbortSignal,
    URL,
    Request: class extends Request {
      constructor(path: string, init: RequestInit) { super(new URL(path, origin), init); }
    },
    VERSION: "new",
    FILES: ["/index.html", "/app.js", "/assets/AudioPlayer-abc.js", "/assets/Watch-abc.js"],
  });
  function request(path: string, mode = "cors", auth = false) {
    const respondWith = vi.fn();
    handlers.get("fetch")!({
      request: {
        url: new URL(path, origin).href,
        method: "GET",
        mode,
        headers: new Headers(auth ? { Authorization: "Bearer fixture" } : {}),
      },
      respondWith,
    });
    return respondWith.mock.calls[0]?.[0];
  }
  return { request, handlers, match, matchAll, caches, fetch, addAll, skipWaiting };
}

describe("offline app shell", () => {
  it("installs all lazy routes and controls together or leaves the working build in place", async () => {
    const { handlers, addAll, skipWaiting } = worker();
    const install = () => new Promise(resolve => handlers.get("install")!({ waitUntil: resolve }));
    addAll.mockRejectedValueOnce(new TypeError("interrupted"));
    await expect(install()).rejects.toThrow("interrupted");
    expect(skipWaiting).not.toHaveBeenCalled();
    await install();
    expect(skipWaiting).toHaveBeenCalledOnce();
    expect(addAll.mock.calls[1][0].map((r: Request) => [new URL(r.url).pathname, r.cache])).toEqual([
      ["/index.html", "reload"], ["/app.js", "reload"],
      ["/assets/AudioPlayer-abc.js", "default"], ["/assets/Watch-abc.js", "default"],
    ]);
  });

  it("uses a complete installed build without waiting on even a successful network", async () => {
    const { request, fetch, match } = worker();
    const updated = new Response("updated", { headers: { "Content-Type": "text/html; charset=utf-8" } });
    fetch.mockResolvedValueOnce(updated);
    expect(await request("/login", "navigate")).toBe("cached");
    expect(match).toHaveBeenCalledWith("/index.html", { cacheName: "url-keep-shell-new" });
    expect(await request("/app.js")).toBe("cached");
    expect(fetch).not.toHaveBeenCalled();
    match.mockResolvedValueOnce(undefined);
    expect(await request("/settings", "navigate")).toBe(updated);
  });

  it("uses the installed shell during a server restart", async () => {
    const { request, fetch } = worker();
    fetch.mockResolvedValueOnce(new Response("restarting", { status: 503 }));
    expect(await request("/settings", "navigate")).toBe("cached");
  });

  it("serves deep links and build assets without caching API data", async () => {
    const { request, match } = worker();
    expect(await request("/read/id", "navigate")).toBe("cached");
    expect(match).toHaveBeenCalledWith("/index.html", { cacheName: "url-keep-shell-new" });
    expect(await request("/app.js")).toBe("cached");
    expect(request("/api/sync/manifest")).toBeUndefined();
    expect(request("/api/instance", "navigate")).toBeUndefined();
    expect(request("/api", "navigate")).toBeUndefined();
    expect(request("/app.js", "cors", true)).toBeUndefined();
    expect(request("https://api.example/app.js")).toBeUndefined();
    expect(request("/__audio/id")).toBeUndefined();
  });

  it("clears only superseded versions of the app shell", async () => {
    const { handlers, caches } = worker();
    await new Promise((resolve) => handlers.get("activate")!({ waitUntil: resolve }));
    expect(caches.delete).toHaveBeenCalledExactlyOnceWith("url-keep-shell-old");
  });

  it("lets an open tab import its previous reader after an update and an outage", async () => {
    const { handlers, matchAll, match, caches, request, fetch } = worker();
    matchAll.mockResolvedValue([{}]);
    caches.keys.mockResolvedValueOnce([
      "url-keep-shell-older", "url-keep-shell-old", "url-keep-shell-incomplete",
      "url-keep-shell-new", "url-keep-audio",
    ]);
    match.mockResolvedValueOnce(undefined); // interrupted install
    await new Promise(resolve => handlers.get("activate")!({ waitUntil: resolve }));
    expect(caches.delete.mock.calls).toEqual([["url-keep-shell-incomplete"], ["url-keep-shell-older"]]);
    for (const path of ["/assets/Reader-abc123.js", "/assets/XReader-abc123.css"]) {
      expect(await request(path)).toBe("cached");
      expect(match).toHaveBeenLastCalledWith(path, { cacheName: "url-keep-shell-old" });
    }
    expect(await request("/settings", "navigate")).toBe("cached");
    expect(match).toHaveBeenLastCalledWith("/index.html", { cacheName: "url-keep-shell-new" });
    expect(request("/assets/private.json")).toBeUndefined();
    expect(request("/assets/old.js")).toBeUndefined();
    expect(request("/assets/Reader-abc123.js", "cors", true)).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });
});

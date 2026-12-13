import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

function worker() {
  const handlers = new Map<string, (event: unknown) => void>();
  const match = vi.fn().mockResolvedValue("cached");
  const fetch = vi.fn().mockRejectedValue(new TypeError("offline"));
  const caches = {
    open: vi.fn(async () => ({ match })),
    keys: async () => ["url-keep-shell-old", "url-keep-shell-new", "url-keep-audio"],
    delete: vi.fn(),
  };
  const origin = "https://app.example";
  runInNewContext(readFileSync(resolve(import.meta.dirname, "sw.js"), "utf8"), {
    self: {
      location: { origin },
      clients: { claim: vi.fn() },
      addEventListener: handlers.set.bind(handlers),
    },
    caches,
    fetch,
    AbortSignal,
    URL,
    VERSION: "new",
    FILES: ["/index.html", "/app.js"],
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
  return { request, handlers, match, caches, fetch };
}

describe("offline app shell", () => {
  it("loads the latest form on reload while the next worker installs", async () => {
    const { request, fetch, match } = worker();
    const updated = new Response("updated", { headers: { "Content-Type": "text/html; charset=utf-8" } });
    fetch.mockResolvedValueOnce(updated);
    expect(await request("/login", "navigate")).toBe(updated);
    expect(fetch).toHaveBeenCalledWith("/index.html", expect.objectContaining({ cache: "no-store" }));
    expect(match).not.toHaveBeenCalled();
    expect(await request("/app.js")).toBe("cached");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("uses the installed shell during a server restart", async () => {
    const { request, fetch } = worker();
    fetch.mockResolvedValueOnce(new Response("restarting", { status: 503 }));
    expect(await request("/settings", "navigate")).toBe("cached");
  });

  it("serves deep links and build assets without caching API data", async () => {
    const { request, match } = worker();
    expect(await request("/read/id", "navigate")).toBe("cached");
    expect(match).toHaveBeenCalledWith("/index.html");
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
});

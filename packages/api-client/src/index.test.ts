import fixtures from "../../shared/test/protocol.json";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, UrlKeepClient } from "./index";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("UrlKeepClient request ownership", () => {
  it("uses no-store for private synchronization and content reads", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ revision: 0 }))
      .mockResolvedValueOnce(new Response("<p>article</p>"));
    vi.stubGlobal("fetch", fetchMock);
    const client = new UrlKeepClient({
      baseUrl: "https://api.example.com",
      getToken: () => "token",
    });

    await client.getSyncRevision();
    await client.getArticleBody("article-1");

    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: "no-store" });
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ cache: "no-store" });
  });

  it("preserves the server retryable classification", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { error: { code: "service_unavailable", message: "try later", retryable: true } },
            { status: 503 },
          ),
        ),
    );
    const client = new UrlKeepClient({ baseUrl: "https://api.example.com" });

    await expect(client.getSyncRevision()).rejects.toMatchObject({
      code: "service_unavailable",
      retryable: true,
    });
  });

  it("invalidates auth only for authenticated 401 responses", async () => {
    const onUnauthorized = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ error: { code: "unauthorized", message: "expired" } }, { status: 401 }),
        ),
    );
    const client = new UrlKeepClient({
      baseUrl: "https://api.example.com",
      getToken: () => "token",
      onUnauthorized,
    });

    await expect(client.me()).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("retains auth on network and server failures", async () => {
    const onUnauthorized = vi.fn();
    const client = new UrlKeepClient({
      baseUrl: "https://api.example.com",
      getToken: () => "token",
      onUnauthorized,
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("offline")));
    await expect(client.me()).rejects.toMatchObject({ code: "network_error" });

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ error: { code: "server_error", message: "failed" } }, { status: 500 }),
        ),
    );
    await expect(client.me()).rejects.toMatchObject({ status: 500 });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("treats a proxy answering for a stopped server as no answer", async () => {
    const client = new UrlKeepClient({ baseUrl: "https://api.example.com", getToken: () => "token" });
    for (const status of [502, 503, 504]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
      await expect(client.instance()).rejects.toMatchObject({ status: 0, code: "network_error" });
      await expect(client.getArticleBody("article-1")).rejects.toMatchObject({ status: 0 });
    }
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>Bad gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } })),
    );
    await expect(client.me()).rejects.toMatchObject({ status: 0 });
    // The server's own 503 keeps its meaning.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ error: { code: "not_ready", message: "later" } }, { status: 503 })),
    );
    await expect(client.me()).rejects.toMatchObject({ status: 503, code: "not_ready" });
  });

  it("forwards cancellation to narration audio reads", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("audio"));
    vi.stubGlobal("fetch", fetchMock);
    const client = new UrlKeepClient({
      baseUrl: "https://api.example.com",
      getToken: () => "token",
    });
    const controller = new AbortController();

    await client.getNarrationAudio("bookmark-1", controller.signal);

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.com/bookmarks/bookmark-1/narration/audio",
      expect.objectContaining({ signal: controller.signal }),
    );
  });
});

it("shares the discovery, session and save contract with iPhone", async () => {
  const mock = vi
    .fn()
    .mockResolvedValueOnce(Response.json(fixtures.instance))
    .mockResolvedValueOnce(Response.json(fixtures.login))
    .mockResolvedValueOnce(Response.json(fixtures.saved))
    .mockResolvedValueOnce(Response.json(fixtures.captured));
  vi.stubGlobal("fetch", mock);
  const client = new UrlKeepClient({ baseUrl: "https://keep.example/api" });
  expect(await client.instance()).toEqual(fixtures.instance);
  expect(
    await client.login({ email: "reader@example.com", password: "fixture", client_name: "phone" }),
  ).toMatchObject(fixtures.login);
  expect(
    await client.saveBookmark({ url: "https://example.com/story", saved_via: "ios_share" }),
  ).toMatchObject(fixtures.saved);
  expect(
    await client.captureBookmark(fixtures.saved.item.bookmark.id, "<article/>", "base", "approval"),
  ).toEqual(fixtures.captured);
  expect(new Headers(mock.mock.calls[3][1].headers).get("X-URL-Keep-Base")).toBe("base");
  expect(new Headers(mock.mock.calls[3][1].headers).get("X-URL-Keep-Replace")).toBe("approval");
  expect(mock.mock.calls[0][1]).toMatchObject({ credentials: "omit", redirect: "error" });
});

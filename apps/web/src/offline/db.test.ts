import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindPrivateStorage, clearOfflineData, closeOfflineDb, getOfflineDb } from "./db";

async function deleteDatabase() {
  bindPrivateStorage("test");
  await closeOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("url-keep:test");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

beforeEach(deleteDatabase);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("offline account storage", () => {
  it("creates the scoped read-model schema", async () => {
    const db = await getOfflineDb();
    expect(db.name).toBe("url-keep:test");
    expect(db.version).toBe(3);
    expect([...db.objectStoreNames]).toEqual([
      "article_bodies",
      "article_meta",
      "audio_settings",
      "bookmarks",
      "offline_audio",
      "outbox",
      "sync_meta",
      "x_threads",
    ]);
  });

  it("clears private read-model rows and media caches but preserves audio settings", async () => {
    const db = await getOfflineDb();
    await db.add("outbox", {
      kind: "save", input: { url: "https://example.org", saved_via: "web" }, queued: "2026-01-01",
    });
    await db.put("bookmarks", {
      id: "bookmark-1",
      url: "https://example.com",
      normalized_url: "https://example.com",
      bucket: "reading",
      title: "Example",
      title_source: "client",
      image_url: null,
      site_name: null,
      extraction_status: "complete",
      share_url: null,
      saved_via: "web",
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
    });
    await db.put("article_meta", {
      bookmark_id: "bookmark-1",
      id: "00000000-0000-4000-8000-000000000001",
      status: "complete",
      failure_code: null,
      title: "Example",
      word_count: 1,
      author: null,
      published_date: null,
      content_source: "server",
      preview: false,
      updated_at: "2026-01-01",
      narration: null,
    });
    await db.put("article_bodies", {
      article_id: "00000000-0000-4000-8000-000000000001",
      content_html: "<p>Example</p>",
    });
    await db.put("sync_meta", {
      key: "state",
      accepted_revision: 1,
    });
    await db.put("audio_settings", {
      key: "audio",
      enabled: true,
      byte_limit: 250 * 1024 * 1024,
    });
    const deleteCache = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("caches", { delete: deleteCache });

    await clearOfflineData();

    expect(await db.count("bookmarks")).toBe(0);
    expect(await db.count("outbox")).toBe(0);
    expect(await db.count("article_meta")).toBe(0);
    expect(await db.count("article_bodies")).toBe(0);
    expect(await db.count("sync_meta")).toBe(0);
    expect(await db.count("offline_audio")).toBe(0);
    expect(await db.get("audio_settings", "audio")).toMatchObject({ enabled: true });
    expect(deleteCache).toHaveBeenCalledWith("url-keep-audio:test");
  });
});

it("keeps a version 2 library readable offline while adding the change queue", async () => {
  const before = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("url-keep:test", 2);
    request.onupgradeneeded = () => {
      const library = request.result;
      library.createObjectStore("sync_meta", { keyPath: "key" }).put({ key: "state", accepted_revision: 12 });
      library.createObjectStore("article_bodies", { keyPath: "article_id" })
        .put({ article_id: "old", content_html: "<p>Already downloaded</p>" });
      library.createObjectStore("x_threads", { keyPath: "version" }).put({ version: "thread" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  before.close();
  const db = await getOfflineDb();
  expect(await db.get("sync_meta", "state")).toMatchObject({ accepted_revision: 12 });
  expect(await db.get("article_bodies", "old")).toMatchObject({ content_html: "<p>Already downloaded</p>" });
  expect(await db.getAllKeys("x_threads")).toEqual(["thread"]);
  expect(await db.count("outbox")).toBe(0);
});

it("upgrades a version 1 library in place, keeping saved bodies and requesting new metadata", async () => {
  const before = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("url-keep:test", 1);
    request.onupgradeneeded = () => {
      const library = request.result;
      library.createObjectStore("sync_meta", { keyPath: "key" }).put({ key: "state", accepted_revision: 10 });
      library.createObjectStore("article_bodies", { keyPath: "article_id" })
        .put({ article_id: "old", content_html: "<p>Already downloaded</p>" });
      library.createObjectStore("bookmarks", { keyPath: "id" }).put({ id: "old-link", title: "My title" });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  before.close();
  const after = await getOfflineDb();
  expect(await after.get("sync_meta", "state")).toBeUndefined();
  expect((await after.get("article_bodies", "old"))?.content_html).toBe("<p>Already downloaded</p>");
  expect((await after.get("bookmarks", "old-link"))?.title).toBe("My title");
  expect(await after.count("x_threads")).toBe(0);
});

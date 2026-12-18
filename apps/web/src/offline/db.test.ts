import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindPrivateStorage, clearOfflineData, closeOfflineDb, getOfflineArticle, getOfflineDb, getOfflineLibrary,
} from "./db";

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

  it.each([1, 2])("opens a version %i library offline and adds the edit queue in place", async version => {
    const old = await openDB("url-keep:test", version, {
      upgrade(db) {
        db.createObjectStore("bookmarks", { keyPath: "id" });
        db.createObjectStore("sync_meta", { keyPath: "key" });
        db.createObjectStore("audio_settings", { keyPath: "key" });
        db.createObjectStore("offline_audio", { keyPath: "narration_id" })
          .createIndex("by-accessed", "last_accessed_at");
        db.createObjectStore("article_meta", { keyPath: "bookmark_id" })
          .createIndex("by-article", "id", { unique: true });
        db.createObjectStore("article_bodies", { keyPath: "article_id" });
        if (version === 2) db.createObjectStore("x_threads", { keyPath: "version" });
      },
    });
    await old.put("bookmarks", { id: "save", title: "Saved title" });
    await old.put("article_meta", { bookmark_id: "save", id: "copy", status: "complete" });
    await old.put("article_bodies", { article_id: "copy", content_html: "<p>Downloaded</p>" });
    await old.put("sync_meta", { key: "state", accepted_revision: 12 });
    if (version === 2) await old.put("x_threads", { version: "thread" });
    old.close();

    const library = await getOfflineLibrary();
    expect(library.items.map(item => item.title)).toEqual(["Saved title"]);
    expect(library.ids.has("save")).toBe(true);
    expect((await getOfflineArticle("save"))?.content_html).toBe("<p>Downloaded</p>");
    expect(library.state?.accepted_revision).toBe(version === 1 ? undefined : 12);
    expect(library.pending).toEqual([]);
    const db = await getOfflineDb();
    expect(await db.getAllKeys("x_threads")).toEqual(version === 1 ? [] : ["thread"]);
    await db.add("outbox", { kind: "rename", id: "save", original: "Saved title", title: "Edited", queued: "2026-01-01" });
    await closeOfflineDb();
    expect((await getOfflineLibrary()).items[0].title).toBe("Edited");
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

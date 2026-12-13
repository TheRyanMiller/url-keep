import { expect, it, vi } from "vitest";
import { videoInfo } from "@url-keep/shared";
import { testDatabase } from "./test-database";
import { saveBookmark } from "./save";
import { bookmarkToApi, normalizeUrl } from "./utils";
import { enrichVideo, migrateVideos } from "./video-metadata";

const id = "AbCdef_-123";
const watch = "https://www.youtube.com/watch?v=" + id;
const short = "https://youtu.be/" + id + "?t=1m23s&si=skip";
it("deduplicates per account across video URLs without losing the selected start", async () => {
  const store = testDatabase();
  for (const url of [
    short,
    watch,
    "https://m.youtube.com/watch?v=" + id + "&list=anything",
    ...["live", "shorts", "embed"].map((path) => "https://youtube.com/" + path + "/" + id),
  ]) {
    expect(normalizeUrl(url)).toBe(watch);
    saveBookmark(store, "user-1", { url, saved_via: "web" });
  }
  expect(videoInfo(short)?.start).toBe(83);
  expect(videoInfo("https://youtube.com.example/watch?v=" + id)).toBeNull();
  expect(videoInfo("https://youtube.com/playlist?list=abc")).toBeNull();
  const first = store.getBookmarkByNormalizedUrl("user-1", watch)!;
  expect(first.url).toBe(short);
  expect(store.listManifest("user-1", { limit: 100 }).items).toHaveLength(1);
  const get = vi.fn(async () =>
    Response.json({
      title: "Public video",
      author_name: "Channel",
      thumbnail_url: "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg",
    }),
  );
  const revision = store.getSyncRevision("user-1");
  const request = enrichVideo(store.db, get, new AbortController().signal);
  store.rename("user-1", first.id, "Personal title", new Date().toISOString());
  await request;
  expect(get).toHaveBeenCalledTimes(1);
  expect(store.getBookmarkByNormalizedUrl("user-1", watch)).toMatchObject({
    title: "Personal title",
    siteName: "Channel",
    imageUrl: expect.stringContaining("ytimg.com"),
  });
  expect(store.getSyncRevision("user-1")).toBeGreaterThan(revision);
  expect(store.db.all("SELECT * FROM extraction_jobs")).toEqual([]);
});
it("consolidates old saves without losing titles or mixing accounts", () => {
  const store = testDatabase();
  store.db.run(
    "INSERT INTO users(id,email,password_hash,created_at) VALUES ('other','other@example.com','unused','today')",
  );
  for (const user of ["user-1", "other"])
    for (const url of [watch, short]) {
      store.db.run(
        `INSERT INTO bookmarks(id,user_id,url,normalized_url,bucket,title,title_source,created_at,updated_at,saved_via) VALUES(?,?,?,?,'videos',?,?, 'today','today','web')`,
        crypto.randomUUID(),
        user,
        url,
        url,
        user,
        url === watch ? "user" : "fallback",
      );
    }
  store.db.run("DELETE FROM video_metadata");
  migrateVideos(store.db);
  for (const user of ["user-1", "other"]) {
    expect(store.getBookmarkByNormalizedUrl(user, watch)).toMatchObject({
      title: user,
      url: short,
    });
    expect(store.listManifest(user, { limit: 100 }).items).toHaveLength(1);
  }
});
const lookup = (store: ReturnType<typeof testDatabase>, response: () => Response) => {
  const get = vi.fn(async () => response());
  return { get, run: () => enrichVideo(store.db, get, new AbortController().signal) };
};
const found = () =>
  Response.json({
    title: "Public video",
    author_name: "Channel",
    thumbnail_url: "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg",
  });
const due = (store: ReturnType<typeof testDatabase>) =>
  store.db.run("UPDATE video_metadata SET next_at=0");

it("gives up on a failing provider after four retries and keeps the original link", async () => {
  const store = testDatabase();
  saveBookmark(store, "user-1", { url: short, saved_via: "ios_share" });
  const { get, run } = lookup(store, () => new Response(null, { status: 503 }));
  await run();
  expect(store.db.get("SELECT attempts FROM video_metadata")).toEqual({ attempts: 1 });
  for (let i = 0; i < 6; i++) {
    due(store);
    await run();
  }
  expect(get).toHaveBeenCalledTimes(5);
  expect(store.db.all("SELECT * FROM video_metadata")).toEqual([]);
  expect(store.getBookmarkByNormalizedUrl("user-1", watch)?.url).toBe(short);
});

it("stops asking about a video the provider no longer shows", async () => {
  const store = testDatabase();
  saveBookmark(store, "user-1", {
    url: watch,
    title: "Saved title",
    site_name: "From the page",
    saved_via: "extension",
  });
  const { get, run } = lookup(store, () => new Response(null, { status: 404 }));
  await run();
  await run();
  expect(get).toHaveBeenCalledTimes(1);
  expect(store.db.all("SELECT * FROM video_metadata")).toEqual([]);
  // Nothing came from the provider, so nothing of the save is taken away.
  expect(store.getBookmarkByNormalizedUrl("user-1", watch)).toMatchObject({
    title: "Saved title",
    siteName: "From the page",
  });
});

it("keeps the title when the provider's thumbnail and channel expire", async () => {
  const store = testDatabase();
  saveBookmark(store, "user-1", { url: watch, saved_via: "web" });
  await lookup(store, found).run();
  store.db.run("UPDATE video_metadata SET next_at=0,expires_at=1");
  await lookup(store, () => new Response(null, { status: 503 })).run();
  expect(store.getBookmarkByNormalizedUrl("user-1", watch)).toMatchObject({
    title: "Public video",
    siteName: null,
    imageUrl: null,
  });
  // A removed video loses the provider's fields at once and is never asked about again.
  due(store);
  await lookup(store, found).run();
  store.db.run("UPDATE video_metadata SET next_at=0");
  await lookup(store, () => new Response(null, { status: 404 })).run();
  expect(store.getBookmarkByNormalizedUrl("user-1", watch)).toMatchObject({
    title: "Public video",
    siteName: null,
    imageUrl: null,
  });
  expect(store.db.all("SELECT * FROM video_metadata")).toEqual([]);
});

it("preserves saved fields when a partial provider result disappears", async () => {
  const store = testDatabase();
  const saved = { site_name: "Page channel", image_url: "https://cdn.example/poster.jpg" };
  saveBookmark(store, "user-1", { url: watch, saved_via: "extension", ...saved });
  await lookup(store, () => Response.json({ title: "Title only" })).run();
  due(store);
  await lookup(store, () => new Response(null, { status: 404 })).run();
  expect(store.getBookmarkByNormalizedUrl("user-1", watch)).toMatchObject({
    title: "Title only",
    siteName: saved.site_name,
    imageUrl: saved.image_url,
  });
});

it("falls back to saved metadata and refreshes the manifest when provider fields expire", async () => {
  const store = testDatabase();
  saveBookmark(store, "user-1", { url: watch, saved_via: "extension", site_name: "From page" });
  await lookup(store, found).run();
  const manifest = () => store.listManifest("user-1", { limit: 1 }).items[0].bookmark;
  expect(manifest()).toMatchObject({ siteName: "Channel", imageUrl: expect.stringContaining("ytimg") });
  const revision = store.getSyncRevision("user-1");
  store.db.run("UPDATE video_metadata SET next_at=0,expires_at=1");
  await lookup(store, () => new Response(null, { status: 503 })).run();
  expect(manifest()).toMatchObject({ siteName: "From page", imageUrl: null });
  expect(store.getSyncRevision("user-1")).toBeGreaterThan(revision);
});

it("can fill saved fields on a second save while provider metadata is visible", async () => {
  const store = testDatabase();
  saveBookmark(store, "user-1", { url: watch, saved_via: "web" });
  await lookup(store, found).run();
  saveBookmark(store, "user-1", { url: short, saved_via: "extension", site_name: "From page" });
  due(store);
  await lookup(store, () => new Response(null, { status: 404 })).run();
  expect(store.getBookmarkByNormalizedUrl("user-1", watch)).toMatchObject({
    siteName: "From page",
    imageUrl: null,
  });
});

it("leaves ordinary articles on a video provider’s site readable", () => {
  const store = testDatabase();
  const url = "https://www.loom.com/blog/remote-work";
  saveBookmark(store, "user-1", { url, saved_via: "web" });
  expect(store.getBookmarkByNormalizedUrl("user-1", url)).toMatchObject({
    bucket: "reading",
    extractionStatus: "pending",
  });
});

it.each([
  "https://www.youtube.com/clip/Abc123",
  "https://youtube.com/playlist?list=abc",
  "https://www.loom.com/embed/ABCD",
  "https://www.loom.com/folder/team",
  "https://vimeo.com/showcase/1234567/video/43210",
])("keeps %s as a source link without extraction or provider requests", async (url) => {
  const store = testDatabase();
  saveBookmark(store, "user-1", { url, saved_via: "extension" });
  const item = store.getBookmarkByNormalizedUrl("user-1", url)!;
  expect(item.bucket).toBe("videos");
  expect(bookmarkToApi(item, null).video).toBeUndefined();
  expect(store.db.all("SELECT * FROM extraction_jobs")).toEqual([]);
  const { get, run } = lookup(store, found);
  await run();
  expect(get).not.toHaveBeenCalled();
  expect(store.db.all("SELECT * FROM video_metadata")).toEqual([]);
});

it("saves one Loom video per share and asks nothing about a link it cannot play", async () => {
  const store = testDatabase();
  const loom = "https://www.loom.com/share/0123456789abcdef0123456789abcdef";
  for (const url of [loom, loom + "?sid=another-viewer", "https://loom.com/share/0123456789abcdef0123456789abcdef"])
    saveBookmark(store, "user-1", { url, saved_via: "web" });
  const { bookmark } = saveBookmark(store, "user-1", {
    url: "https://vimeo.com/123456789/abcdef0123",
    saved_via: "web",
  }) as { bookmark: { bucket: string; id: string } };
  expect(store.listManifest("user-1", { limit: 100 }).items).toHaveLength(2);
  // A private Vimeo link is still a video, with nothing to extract and nothing to look up.
  expect(bookmark.bucket).toBe("videos");
  expect(store.db.all("SELECT * FROM extraction_jobs")).toEqual([]);
  expect(bookmarkToApi(store.getBookmarkById("user-1", bookmark.id)!, null).video).toBeUndefined();
  const { get, run } = lookup(store, found);
  await run();
  await run();
  await run();
  expect(get).toHaveBeenCalledTimes(1);
  expect(String(get.mock.lastCall)).toContain(encodeURIComponent(loom));
  expect(store.db.all("SELECT * FROM video_metadata")).toHaveLength(1);
});

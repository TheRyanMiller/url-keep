import { expect, it, vi } from "vitest";
import { videoInfo } from "@url-keep/shared";
import { testDatabase } from "./test-database";
import { saveBookmark } from "./save";
import { normalizeUrl } from "./utils";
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
it("retries metadata failures without dropping the original link", async () => {
  const store = testDatabase();
  saveBookmark(store, "user-1", { url: short, saved_via: "ios_share" });
  await enrichVideo(
    store.db,
    async () => new Response(null, { status: 503 }),
    new AbortController().signal,
  );
  expect(store.db.get("SELECT attempts FROM video_metadata")).toEqual({ attempts: 1 });
  expect(store.getBookmarkByNormalizedUrl("user-1", watch)?.url).toBe(short);
});

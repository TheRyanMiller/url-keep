import { hash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { testDatabase } from "./test-database";
import { VideoDownloads, videoConfig } from "./video-downloads";
import { saveBookmark } from "./save";
import { createApp } from "./app";
import { newToken } from "./accounts";
import { downloadStatusSchema } from "@url-keep/shared";

const media = Buffer.from("000000186674797069736f6d0000020069736f6d69736f32", "hex");
const url = "https://media.example.com/test.mp4";
function fixture(
  response: typeof fetch = async () =>
    new Response(media, { headers: { "Content-Type": "video/mp4" } }),
) {
  const store = testDatabase();
  const folder = mkdtempSync(join(tmpdir(), "keep-video-"));
  const config = videoConfig({ VIDEO_DOWNLOAD_HOSTS: "media.example.com" });
  const source = vi.fn(response);
  const manager = new VideoDownloads(folder, config, source);
  onTestFinished(async () => {
    await manager.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const pepper = "p".repeat(32);
  const app = createApp();
  const owner = store.accounts.getUserByEmail("test@example.com")!;
  function login() {
    const { record, token } = newToken(owner, "test", "device", pepper);
    store.accounts.insertAccessToken(record, owner.passwordHash);
    return token;
  }
  const token = login();
  const request = (path: string, method = "GET", body?: unknown, key = token, range = "") =>
    app.request(
      "http://localhost/" + path,
      {
        headers: { Authorization: "Bearer " + key, ...(range ? { Range: range } : {}) },
        method,
        body: body ? JSON.stringify(body) : undefined,
      },
      {
        DB: store.db,
        TOKEN_PEPPER: pepper,
        PUBLIC_ORIGIN: "http://localhost:8788",
        DOWNLOADS: manager,
      },
    );
  saveBookmark(store, owner.id, { url, saved_via: "web" });
  const bookmark = store.getBookmarkByNormalizedUrl(owner.id, url)!;
  return { store, source, manager, folder, request, login, bookmark, config };
}
it("prepares only on request and releases after verified range transfer", async () => {
  const { source, manager, request, bookmark, login, folder } = fixture();
  expect(source).not.toHaveBeenCalled();
  const prepare = await request("bookmarks/" + bookmark.id + "/download", "POST", {
    quality: 720,
    available: 1024,
  });
  expect(prepare.status).toBe(202);
  const { id } = downloadStatusSchema.parse(await prepare.json());
  const path = "downloads/" + id;
  await vi.waitFor(async () => expect((await (await request(path)).json()).state).toBe("ready"));
  expect((await request(path + "/file", "GET", null, login())).status).toBe(404);
  expect((await request(path, "GET", null, login())).status).toBe(404);
  const part = await request(path + "/file", "GET", null, undefined, "bytes=5-");
  expect(part.status).toBe(206);
  expect(part.headers.get("etag")).toBe('"' + hash("sha256", media) + '"');
  expect(Buffer.from(await part.arrayBuffer())).toEqual(media.subarray(5));
  expect((await request(path + "/file", "GET", null, undefined, "bytes=999-")).status).toBe(416);
  expect((await request(path, "DELETE")).status).toBe(204);
  expect(readdirSync(folder)).toEqual([]);
  expect(manager.eligible("https://media.example.com.evil.com/test.mp4")).toBe(false);
  expect(manager.eligible("https://www.youtube.com/watch?v=AbCdEfGhI02")).toBe(false);
});
it("limits unknown lengths during transfer and rejects simultaneous work", async () => {
  const { manager, bookmark, folder } = fixture();
  const status = manager.start(bookmark, "a", 720, 12);
  expect(manager.start(bookmark, "a", 720, 12)).toBe(status);
  expect(manager.start(bookmark, "other", 720, 12)).toBe("busy");
  await vi.waitFor(() => expect(status).toMatchObject({ state: "failed", error: "device_full" }));
  expect(readdirSync(folder)).toEqual([]);
});
it("cancels transfers and removes abandoned files after restart", async () => {
  const { manager, bookmark, folder, config } = fixture(
    async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(media);
          },
        }),
        { headers: { "Content-Type": "video/mp4" } },
      ),
  );
  const status = manager.start(bookmark, "a", 720, 1024);
  if (typeof status === "string") throw Error(status);
  await manager.remove(manager.get(status.id, bookmark.userId, "a")!);
  await manager.close();
  writeFileSync(join(folder, status.id + ".part"), "partial");
  const second = new VideoDownloads(folder, config);
  expect(readdirSync(folder)).toEqual([]);
  await second.close();
});

it("refreshes cached video eligibility when the operator changes the policy", async () => {
  const { manager, store, config, request, bookmark } = fixture();
  const revision = () => store.getSyncRevision(bookmark.userId);
  manager.syncPolicy(store.db);
  const before = revision();
  manager.syncPolicy(store.db);
  expect(revision()).toBe(before);
  const first = await (await request("sync/manifest")).json();
  expect(first.items[0].bookmark).toMatchObject({
    video: { provider: "file" },
    downloadable: true,
  });
  config.hosts.clear();
  manager.syncPolicy(store.db);
  expect(revision()).toBeGreaterThan(before);
  const next = await (await request("sync/manifest")).json();
  expect(next.items[0].bookmark.downloadable).toBeUndefined();
});

it("discards the staged copy as soon as the bookmark is deleted", async () => {
  const { manager, bookmark, folder, request } = fixture();
  const result = await request("bookmarks/" + bookmark.id + "/download", "POST", {
    quality: 720,
    available: 1024,
  });
  const { id } = await result.json();
  await vi.waitFor(async () =>
    expect((await (await request("downloads/" + id)).json()).state).toBe("ready"),
  );
  expect(
    (await request("bookmarks/by-url?url=" + encodeURIComponent(bookmark.url), "DELETE")).status,
  ).toBe(204);
  expect(readdirSync(folder)).toEqual([]);
  expect(manager.eligible(bookmark.url)).toBe(true);
  expect((await request("downloads/" + id)).status).toBe(404);
});

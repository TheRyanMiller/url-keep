import type { SpawnOptions, SpawnSyncOptions } from "node:child_process";
import { hash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { testDatabase } from "./test-database";
import { VideoDownloads, toolVersions, videoConfig } from "./video-downloads";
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
  const config = videoConfig({});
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
  // Without the tools only a direct file can be downloaded.
  expect(manager.eligible("https://another.example.org/clip.webm")).toBe(true);
  expect(manager.eligible("https://media.example.com/page")).toBe(false);
  expect(manager.eligible("https://www.youtube.com/watch?v=AbCdEfGhI02")).toBe(false);
});
it("never offers or starts a server download from a private destination", async () => {
  const { source, store, manager, request, bookmark } = fixture();
  const local = "https://127.0.0.1/clip.mp4";
  for (const host of ["localhost", "[::1]", "intranet", "printer.local", "10.0.0.1"]) {
    expect(manager.eligible(`https://${host}/clip.mp4`)).toBe(false);
  }
  saveBookmark(store, bookmark.userId, { url: local, saved_via: "web" });
  const id = store.getBookmarkByNormalizedUrl(bookmark.userId, local)!.id;
  const { items } = await (await request("sync/manifest")).json();
  expect(items.find((row: { bookmark: { id: string } }) => row.bookmark.id === id).bookmark.downloadable)
    .toBeUndefined();
  expect((await request("bookmarks/" + id + "/download", "POST", { available: 1024 })).status).toBe(404);
  expect(source).not.toHaveBeenCalled();
});

it("limits unknown lengths during transfer and rejects simultaneous work", async () => {
  const { manager, bookmark, folder } = fixture();
  const status = manager.start(bookmark, "a", 12);
  expect(manager.start(bookmark, "a", 12)).toBe(status);
  expect(manager.start(bookmark, "other", 12)).toBe("busy");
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
  const status = manager.start(bookmark, "a", 1024);
  if (typeof status === "string") throw Error(status);
  await manager.remove(manager.get(status.id, bookmark.userId, "a")!);
  await manager.close();
  writeFileSync(join(folder, status.id + ".part"), "partial");
  mkdirSync(join(folder, crypto.randomUUID()));
  writeFileSync(join(folder, readdirSync(folder).find((name) => !name.includes("."))!, "media.f137.mp4"), "track");
  writeFileSync(join(folder, "notes.txt"), "not ours");
  const second = new VideoDownloads(folder, config);
  expect(readdirSync(folder)).toEqual(["notes.txt"]);
  await second.close();
});

it("lets a second device start while a finished file waits, within the temporary budget", async () => {
  const { manager, bookmark, config } = fixture();
  const ready = async (token: string, available = 1024) => {
    const status = manager.start(bookmark, token, available);
    if (typeof status === "string") return status;
    await vi.waitFor(() => expect(status.state).not.toBe("preparing"));
    return status;
  };
  expect(await ready("phone")).toMatchObject({ state: "ready", bytes: media.length });
  expect(await ready("laptop")).toMatchObject({ state: "ready" });
  // Two copies are held. The budget is what stops a third.
  config.capacity = media.length * 2 + 10;
  expect(await ready("tablet")).toMatchObject({ state: "failed", error: "server_full" });
  config.capacity = media.length * 2;
  expect(await ready("tablet")).toBe("capacity");
});

it("keeps a prepared file while its bytes are moving, up to two hours", async () => {
  const { manager, bookmark } = fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  const status = manager.start(bookmark, "a", 1024);
  if (typeof status === "string") throw Error(status);
  await vi.waitFor(() => expect(status.state).toBe("ready"));
  const job = manager.get(status.id, bookmark.userId, "a")!;
  const start = job.ceiling - 120 * 60000;
  expect(job.expires).toBe(start + 30 * 60000);
  for (const minutes of [29, 58, 87, 116]) {
    vi.setSystemTime(start + minutes * 60000);
    expect(manager.get(status.id, bookmark.userId, "a")).toBe(job);
    await manager.stream(job, undefined, false).arrayBuffer();
    expect(job.expires).toBe(start + Math.min(minutes + 30, 120) * 60000);
  }
  vi.setSystemTime(start + 120 * 60000);
  expect(manager.get(status.id, bookmark.userId, "a")).toBeUndefined();
});

it("refreshes cached video eligibility when the operator adds the tools", async () => {
  const { manager, store, config, request, bookmark } = fixture();
  saveBookmark(store, bookmark.userId, { url: "https://youtu.be/" + youtube, saved_via: "web" });
  type Item = { bookmark: { video: { provider: string }; downloadable?: boolean } };
  const videos = async () => {
    const { items } = (await (await request("sync/manifest")).json()) as { items: Item[] };
    return Object.fromEntries(items.map((i) => [i.bookmark.video.provider, i.bookmark.downloadable]));
  };
  const revision = () => store.getSyncRevision(bookmark.userId);
  manager.syncPolicy(store.db);
  const before = revision();
  manager.syncPolicy(store.db);
  expect(revision()).toBe(before);
  expect(await videos()).toEqual({ file: true, youtube: undefined });
  config.tools = { ytdlp: "/tools/yt-dlp", ffmpeg: "/tools/ffmpeg" };
  manager.syncPolicy(store.db);
  expect(revision()).toBeGreaterThan(before);
  expect(await videos()).toEqual({ file: true, youtube: true });
});

it("discards the staged copy as soon as the bookmark is deleted", async () => {
  const { manager, bookmark, folder, request } = fixture();
  const result = await request("bookmarks/" + bookmark.id + "/download", "POST", {
    available: 1024,
  });
  const { id } = await result.json();
  await vi.waitFor(async () =>
    expect((await (await request("downloads/" + id)).json()).state).toBe("ready"),
  );
  expect((await request("bookmarks/" + bookmark.id, "DELETE")).status).toBe(204);
  expect(readdirSync(folder)).toEqual([]);
  expect(manager.eligible(bookmark.url)).toBe(true);
  expect((await request("downloads/" + id)).status).toBe(404);
});

// Windows cannot execute a script by its shebang. Launch just the test tool
// through Node on every OS, preserving the real argv, pipes and process tree.
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return {
    ...real,
    spawn(command: string, args: string[], options: SpawnOptions) {
      if (command.endsWith("video-tool.cjs")) return real.spawn(process.execPath, [command, ...args], options);
      return real.spawn(command, args, options);
    },
    spawnSync(command: string, args: string[], options: SpawnSyncOptions) {
      if (command.endsWith("video-tool.cjs")) return real.spawnSync(process.execPath, [command, ...args], options);
      return real.spawnSync(command, args, options);
    },
  };
});

const youtube = "AbCdEfGhI02";
function withTools(mode: string) {
  const tools = mkdtempSync(join(tmpdir(), "keep-tools-"));
  const path = join(tools, "video-tool.cjs");
  copyFileSync(new URL("./fixtures/video-tool.cjs", import.meta.url), path);
  chmodSync(path, 0o755);
  writeFileSync(join(tools, "media"), media);
  writeFileSync(join(tools, "mode"), mode);
  const store = testDatabase();
  const folder = mkdtempSync(join(tmpdir(), "keep-video-"));
  const config = videoConfig({ YT_DLP_PATH: path, FFMPEG_PATH: path });
  const manager = new VideoDownloads(folder, config);
  onTestFinished(async () => {
    await manager.close();
    rmSync(folder, { recursive: true, force: true });
    rmSync(tools, { recursive: true, force: true });
  });
  const owner = store.accounts.getUserByEmail("test@example.com")!;
  saveBookmark(store, owner.id, { url: `https://youtu.be/${youtube}?t=90&list=PL123`, saved_via: "web" });
  const bookmark = store.getBookmarkByNormalizedUrl(owner.id, "https://www.youtube.com/watch?v=" + youtube)!;
  const run = async (available = 1024) => {
    const status = manager.start(bookmark, "a", available);
    if (typeof status === "string") throw Error(status);
    await vi.waitFor(() => expect(status.state).not.toBe("preparing"), 5000);
    return status;
  };
  return { manager, folder, tools, path, bookmark, config, run };
}

it("has yt-dlp merge a provider's video in a private folder and stages only the result", async () => {
  const { manager, folder, tools, path, bookmark, run } = withTools("ok");
  const status = await run();
  expect(status).toMatchObject({
    state: "ready",
    bytes: media.length,
    total: media.length,
    mime: "video/mp4",
    sha256: hash("sha256", media),
  });
  expect(readdirSync(folder)).toEqual([status.id + ".part"]);
  const args = readFileSync(join(tools, "args"), "utf8").trim().split("\n");
  // Only the address built from the validated ID reaches the tool: no timestamp, no playlist.
  expect(args.slice(-2)).toEqual(["--", "https://www.youtube.com/watch?v=" + youtube]);
  expect(args.slice(args.indexOf("-P"), args.indexOf("-P") + 4)).toEqual([
    "-P",
    join(folder, status.id),
    "-o",
    "media.%(ext)s",
  ]);
  expect(args[args.indexOf("--ffmpeg-location") + 1]).toBe(path);
  expect(args).toContain("--no-playlist");
  const job = manager.get(status.id, bookmark.userId, "a")!;
  expect(Buffer.from(await manager.stream(job, undefined, false).arrayBuffer())).toEqual(media);
  await manager.remove(job);
  expect(readdirSync(folder)).toEqual([]);
});

it("counts a merge twice against the temporary budget", async () => {
  const { manager, bookmark, config } = withTools("ok");
  config.capacity = media.length * 2 - 1;
  const status = manager.start(bookmark, "a", 1024);
  if (typeof status === "string") throw Error(status);
  // The bound is half the room, one byte short of this file.
  await vi.waitFor(() => expect(status).toMatchObject({ state: "failed", error: "server_full" }));
});

it.each([
  ["a size announced beyond the device's space", "announced", 1024, "device_full", 5000],
  ["a finished file beyond the bound", "ok", media.length - 1, "device_full", media.length],
  ["a folder that outgrows twice the bound", "growing", 100, "device_full", undefined],
  ["a clean exit that wrote nothing", "skipped", 1024, "unavailable", undefined],
  ["a failed run that left a track behind", "broken", 1024, "unavailable", undefined],
  ["a result that is not a video", "text", 1024, "unavailable", undefined],
])("fails and clears the job folder after %s", async (_name, mode, available, error, total) => {
  const { folder, run } = withTools(mode);
  const started = Date.now();
  const status = await run(available);
  expect(status).toMatchObject({ state: "failed", error, bytes: 0 });
  expect(status.total).toBe(total);
  expect(Date.now() - started).toBeLessThan(4000);
  expect(readdirSync(folder)).toEqual([]);
});

it("rounds an approximate size up and still requires the real file to fit", async () => {
  const { run } = withTools("approximate");
  expect(await run(media.length)).toMatchObject({ state: "ready", total: media.length });
});

it("stops yt-dlp and the merge it started when the download is cancelled", async () => {
  const { manager, folder, tools, bookmark } = withTools("merging");
  const status = manager.start(bookmark, "a", 1024);
  if (typeof status === "string") throw Error(status);
  const child = join(tools, "child");
  await vi.waitFor(() => expect(readFileSync(child, "utf8")).toMatch(/\d/));
  const pid = Number(readFileSync(child, "utf8"));
  expect(process.kill(pid, 0)).toBe(true);
  await manager.remove(manager.get(status.id, bookmark.userId, "a")!);
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  expect(readdirSync(folder)).toEqual([]);
});

it("refuses to start with one tool missing or not an executable, and proves both run", () => {
  const { path, config } = withTools("ok");
  expect(() => videoConfig({ YT_DLP_PATH: path })).toThrow("FFMPEG_PATH");
  expect(() => videoConfig({ FFMPEG_PATH: path })).toThrow("YT_DLP_PATH");
  expect(() => videoConfig({ YT_DLP_PATH: path, FFMPEG_PATH: "ffmpeg" })).toThrow("FFMPEG_PATH");
  expect(() => videoConfig({ YT_DLP_PATH: "/nowhere", FFMPEG_PATH: path })).toThrow("YT_DLP_PATH");
  expect(videoConfig({}).tools).toBeUndefined();
  expect(toolVersions(config.tools!)).toEqual({ ytdlp: "tool 1.0", ffmpeg: "tool 1.0" });
});

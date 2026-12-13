import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  openSync,
  statSync,
  accessSync,
  constants,
  mkdirSync,
  readdirSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { videoInfo, videoIdentity, type DownloadStatus } from "@url-keep/shared";
import { publicHost } from "./network";
import { fetchPage } from "./node/fetch";
import type { Database } from "./database";
import type { BookmarkRecord } from "./types";

const GB = 1_000_000_000;
const reserve = 256_000_000;
type Config = {
  hosts: Set<string>;
  videos: Set<string>;
  binary?: string;
  capacity: number;
  maxFile: number;
};
const list = (s?: string) =>
  new Set(
    s
      ?.split(",")
      .map((v) => v.trim())
      .filter(Boolean),
  );
function limit(s: string | undefined, defaultGB: number) {
  const bytes = Number(s ?? defaultGB) * GB;
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw new Error("Invalid video storage limit");
  return bytes;
}
export function videoConfig(env: NodeJS.ProcessEnv): Config {
  const hosts = list(env.VIDEO_DOWNLOAD_HOSTS);
  const videos = list(env.VIDEO_DOWNLOAD_IDS);
  const binary = env.YT_DLP_PATH;
  for (const host of hosts)
    if (!/^[a-z0-9.-]+$/.test(host) || !publicHost(host))
      throw new Error("Use exact public hostnames in VIDEO_DOWNLOAD_HOSTS");
  for (const key of videos)
    if (!/^(youtube:[\w-]{11}|vimeo:\d+|loom:[\w-]+)$/.test(key))
      throw new Error("Invalid VIDEO_DOWNLOAD_IDS entry");
  if (videos.size) {
    if (!binary || !isAbsolute(binary) || !statSync(binary, { throwIfNoEntry: false })?.isFile())
      throw new Error("Set YT_DLP_PATH to the installed executable");
    accessSync(binary, constants.X_OK);
  }
  return {
    hosts,
    videos,
    binary,
    capacity: limit(env.VIDEO_TEMP_GB, 5),
    maxFile: limit(env.VIDEO_FILE_GB, 2),
  };
}

type Job = {
  owner: string;
  token: string;
  bookmark: string;
  quality: number;
  file: string;
  abort: AbortController;
  status: DownloadStatus;
  expires: number;
  running?: Promise<void>;
};
class TooLarge extends Error {}

// The subprocess gets only a canonical provider ID, never a user-supplied URL,
// inherited credentials, arbitrary command flags or an output filename.
async function* retrieve(binary: string, url: string, height: number, signal: AbortSignal) {
  const child = spawn(
    binary,
    [
      "--ignore-config",
      "--no-plugin-dirs",
      "--no-cache-dir",
      "--no-remote-components",
      "--no-playlist",
      "--no-progress",
      "--no-part",
      "--no-write-info-json",
      "--socket-timeout",
      "15",
      "--retries",
      "1",
      "-f",
      `best[ext=mp4][protocol=https][vcodec^=avc1][height<=${height}]/best[ext=mp4][protocol=https][height<=${height}]`,
      "-o",
      "-",
      "--",
      url,
    ],
    {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    },
  );
  const exited = new Promise<boolean>((resolve) => {
    child.once("error", () => resolve(false));
    child.once("close", (code) => resolve(code === 0));
  });
  const kill = () => child.kill("SIGKILL");
  signal.addEventListener("abort", kill, { once: true });
  try {
    for await (const chunk of child.stdout) yield chunk as Buffer;
    if (!(await exited)) throw new Error("Download failed");
  } finally {
    signal.removeEventListener("abort", kill);
    if (child.exitCode === null) kill();
    await exited;
  }
}

export class VideoDownloads {
  private readonly jobs = new Map<string, Job>();
  private readonly timer: NodeJS.Timeout;
  constructor(
    private folder: string,
    readonly config: Config,
    private fetch: typeof globalThis.fetch = fetchPage,
  ) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    // A restart invalidates unfinished transfers. Never touch unrelated files.
    for (const file of readdirSync(folder))
      if (/^[0-9a-f-]{36}\.part$/.test(file)) rmSync(join(folder, file), { force: true });
    this.timer = setInterval(() => this.sweep(), 30_000).unref();
  }

  // Download eligibility is part of each cached manifest.
  syncPolicy(db: Database) {
    const keys = [...this.config.hosts, ...this.config.videos].sort();
    const fingerprint = createHash("sha256").update(JSON.stringify(keys)).digest("hex");
    db.transaction(() => {
      const { changes } = db.run(
        "UPDATE instance SET video_policy=? WHERE video_policy IS NOT ?",
        fingerprint,
        fingerprint,
      );
      if (changes)
        db.run(`UPDATE offline_sync_state SET revision=revision+1 WHERE user_id IN
        (SELECT user_id FROM bookmarks WHERE bucket='videos')`);
    });
  }

  eligible(url: string) {
    const info = videoInfo(url);
    if (!info) return false;
    if (info.provider === "file") return this.config.hosts.has(new URL(url).hostname);
    return !!this.config.binary && this.config.videos.has(info.provider + ":" + info.id);
  }

  get(id: string, user: string, token: string) {
    const job = this.jobs.get(id);
    if (job && job.owner === user && job.token === token && job.expires > Date.now()) return job;
  }

  async discard(user: string, bookmark: string) {
    for (const job of this.jobs.values())
      if (job.owner === user && job.bookmark === bookmark) await this.remove(job);
  }

  start(bookmark: BookmarkRecord, token: string, quality: number, available: number) {
    this.sweep();
    if (bookmark.bucket !== "videos" || !this.eligible(bookmark.url)) return "disabled";
    const active = [...this.jobs.values()];
    // Retry a lost response from this session without preparing the same file twice.
    const previous = active.find((job) => job.owner === bookmark.userId);
    if (
      previous?.token === token &&
      previous.bookmark === bookmark.id &&
      previous.quality === quality &&
      previous.status.state !== "failed" &&
      !previous.abort.signal.aborted
    )
      return previous.status;
    if (active.some((job) => job.running || job.owner === bookmark.userId)) return "busy";
    const free = this.config.capacity - active.reduce((n, job) => n + job.status.bytes, 0);
    const disk = statfsSync(this.folder);
    const max = Math.min(this.config.maxFile, available, free, disk.bavail * disk.bsize - reserve);
    if (max <= 0) return "capacity";
    const id = randomUUID();
    const job: Job = {
      owner: bookmark.userId,
      token,
      bookmark: bookmark.id,
      quality,
      file: join(this.folder, id + ".part"),
      abort: new AbortController(),
      status: { id, state: "preparing", bytes: 0 },
      expires: Date.now() + 30 * 60000,
    };
    this.jobs.set(id, job);
    job.running = this.prepare(job, bookmark.url, quality, max, available).finally(() => {
      job.running = undefined;
    });
    return job.status;
  }

  private async prepare(job: Job, url: string, quality: number, max: number, available: number) {
    const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(20 * 60000)]);
    const status = job.status;
    try {
      const info = videoInfo(url)!;
      let source: AsyncIterable<Uint8Array>;
      let expected = 0;
      let mime = "video/mp4";
      if (info.provider === "file") {
        const res = await this.fetch(url, { redirect: "error", signal });
        mime = res.headers.get("content-type")?.split(";")[0] ?? "";
        expected = Number(res.headers.get("content-length") ?? 0);
        if (
          res.status !== 200 ||
          !res.body ||
          !["video/mp4", "video/webm", "video/x-m4v"].includes(mime) ||
          expected > max
        ) {
          await res.body?.cancel();
          if (expected > max) {
            status.total = expected;
            throw new TooLarge();
          }
          throw new Error("Invalid source");
        }
        if (expected > 0) status.total = expected;
        source = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>);
      } else {
        source = retrieve(
          this.config.binary!,
          videoIdentity(url) ?? "https://www.loom.com/share/" + info.id,
          quality,
          signal,
        );
      }
      const hash = createHash("sha256");
      let prefix = Buffer.alloc(0);
      // An early quota failure can end the pipeline before an asynchronous
      // open finishes. Own the file before starting and close it before unlinking.
      const output = createWriteStream(job.file, { fd: openSync(job.file, "wx", 0o600) });
      const closed = new Promise<void>((resolve) => output.once("close", resolve));
      try {
        await pipeline(
          source,
          async function* (chunks) {
            for await (const chunk of chunks) {
              if (status.bytes + chunk.byteLength > max) throw new TooLarge();
              if (prefix.length < 12)
                prefix = Buffer.concat([prefix, chunk.subarray(0, 12 - prefix.length)]);
              hash.update(chunk);
              status.bytes += chunk.byteLength;
              yield chunk;
            }
          },
          output,
          { signal },
        );
      } finally {
        output.destroy();
        await closed;
      }
      if (
        (expected && expected !== status.bytes) ||
        prefix.length < 12 ||
        (mime === "video/webm"
          ? prefix.readUInt32BE() !== 0x1a45dfa3
          : prefix.toString("ascii", 4, 8) !== "ftyp")
      )
        throw new Error("Invalid media");
      status.sha256 = hash.digest("hex");
      status.mime = mime;
      status.state = "ready";
    } catch (error) {
      rmSync(job.file, { force: true });
      status.state = "failed";
      status.error =
        error instanceof TooLarge
          ? available <= max
            ? "device_full"
            : "server_full"
          : "unavailable";
      status.bytes = 0;
    }
    job.expires = Date.now() + (status.state === "ready" ? 30 : 2) * 60000;
  }

  stream(job: Job, range: string | undefined, head: boolean) {
    const { bytes, sha256, mime, state } = job.status;
    if (state !== "ready" || !sha256 || !mime) return new Response(null, { status: 409 });
    const match = range && /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = match ? Number(match[1]) : 0;
    const end = match && match[2] ? Math.min(Number(match[2]), bytes - 1) : bytes - 1;
    if ((range && !match) || start > end || !Number.isSafeInteger(start))
      return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + bytes } });
    const headers: Record<string, string> = {
      "Content-Type": mime,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
      ETag: '"' + sha256 + '"',
    };
    if (match) headers["Content-Range"] = `bytes ${start}-${end}/${bytes}`;
    const body = head
      ? null
      : (Readable.toWeb(createReadStream(job.file, { start, end, signal: job.abort.signal }), {
          strategy: { highWaterMark: 2 },
        }) as ReadableStream<Uint8Array>);
    return new Response(body, { headers, status: match ? 206 : 200 });
  }
  async remove(job: Job) {
    job.abort.abort();
    await job.running;
    rmSync(job.file, { force: true });
    this.jobs.delete(job.status.id);
  }
  private sweep() {
    for (const job of this.jobs.values()) if (job.expires <= Date.now()) void this.remove(job);
  }
  async close() {
    clearInterval(this.timer);
    await Promise.all([...this.jobs.values()].map((job) => this.remove(job)));
  }
}

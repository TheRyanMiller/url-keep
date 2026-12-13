import { spawn, spawnSync, type ChildProcess } from "node:child_process";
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
  renameSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { videoInfo, videoIdentity, type DownloadStatus } from "@url-keep/shared";
import { publicHost } from "./network";
import { fetchPage } from "./node/fetch";
import type { Database } from "./database";
import type { BookmarkRecord } from "./types";

const GB = 1_000_000_000;
const reserve = 256_000_000;
const minute = 60_000;
// A prepared file waits this long for its device. Bytes still moving reset the wait, up to
// the ceiling.
const IDLE = 30 * minute;
const CEILING = 120 * minute;
type Tools = { ytdlp: string; ffmpeg: string };
type Config = {
  hosts: Set<string>;
  videos: Set<string>;
  // Present whenever a video is listed.
  tools?: Tools;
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
function executable(path: string | undefined, setting: string) {
  if (!path || !isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isFile())
    throw new Error(`Set ${setting} to the installed executable`);
  accessSync(path, constants.X_OK);
  return path;
}
// An explicit setting fails loudly: listing a video without both tools stops the server.
export function videoConfig(env: NodeJS.ProcessEnv): Config {
  const hosts = list(env.VIDEO_DOWNLOAD_HOSTS);
  const videos = list(env.VIDEO_DOWNLOAD_IDS);
  for (const host of hosts)
    if (!/^[a-z0-9.-]+$/.test(host) || !publicHost(host))
      throw new Error("Use exact public hostnames in VIDEO_DOWNLOAD_HOSTS");
  for (const key of videos)
    if (!/^(youtube:[\w-]{11}|vimeo:\d+|loom:[\w-]+)$/.test(key))
      throw new Error("Invalid VIDEO_DOWNLOAD_IDS entry");
  return {
    hosts,
    videos,
    tools: videos.size
      ? {
          ytdlp: executable(env.YT_DLP_PATH, "YT_DLP_PATH"),
          ffmpeg: executable(env.FFMPEG_PATH, "FFMPEG_PATH"),
        }
      : undefined,
    capacity: limit(env.VIDEO_TEMP_GB, 5),
    maxFile: limit(env.VIDEO_FILE_GB, 2),
  };
}

type Job = {
  owner: string;
  token: string;
  bookmark: string;
  file: string;
  abort: AbortController;
  status: DownloadStatus;
  expires: number;
  ceiling: number;
  running?: Promise<void>;
};
class TooLarge extends Error {}

// The tools run without a shell and without this server's secrets.
const toolEnv = () => ({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot });

// H.264 video and AAC audio over HTTPS, up to 1280x720 either way up, else one file with both.
const fit = (track: string) =>
  `(${track}[height>720][height<=1280][width<=720]/${track}[width<=1280][height<=720])`;
const FORMAT =
  `${fit("bv[ext=mp4][protocol=https][vcodec^=avc1]")}+ba[ext=m4a][protocol=https][acodec^=mp4a]/` +
  fit("b[ext=mp4][protocol=https][vcodec^=avc1][acodec^=mp4a]");

// yt-dlp runs FFmpeg as its child for the merge, so both stop together or a merge outlives
// its job. A process that has already been collected is left alone: its number may be reused.
function stopTree(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32")
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

// Downloads the tracks of one video into `folder` and merges them there as media.mp4.
// yt-dlp gets only an address this server built from a validated ID: never a user-supplied
// URL, inherited credentials, command flags or an output name. Nothing from the video reaches
// the filesystem either. Resolves with the exit status once the processes are gone.
async function retrieve(
  tools: Tools,
  url: string,
  folder: string,
  signal: AbortSignal,
  expected: (bytes: number) => void,
) {
  const child = spawn(
    tools.ytdlp,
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
      // Finite videos and finished broadcasts only.
      "--match-filters",
      "live_status=not_live & duration>0",
      "--match-filters",
      "live_status=was_live & duration>0",
      "-f",
      FORMAT,
      "--merge-output-format",
      "mp4",
      "--postprocessor-args",
      "Merger:-movflags +faststart",
      "--ffmpeg-location",
      tools.ffmpeg,
      "--no-simulate",
      "--print",
      "before_dl:%(filesize,filesize_approx)s",
      "-P",
      folder,
      "-o",
      "media.%(ext)s",
      "--",
      url,
    ],
    {
      env: toolEnv(),
      // Standard output carries one line, the expected size. Errors can hold signed addresses.
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      // Its own process group, so the whole group can be stopped at once.
      detached: process.platform !== "win32",
    },
  );
  const exited = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("exit", (code) => resolve(code));
  });
  const drained = new Promise<void>((resolve) => child.stdout.once("close", resolve));
  const stop = () => stopTree(child);
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  let printed = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    if (printed.length > 64) return;
    const first = !printed.includes("\n");
    printed += text;
    const size = /^(\d+(?:\.\d+)?)\r?\n/.exec(printed);
    if (first && size && Number(size[1]) >= 1) expected(Math.ceil(Number(size[1])));
  });
  try {
    const code = await exited;
    // The size line normally ends with the process. Whatever still holds the pipe after
    // that must not hold the job.
    await Promise.race([drained, sleep(1000)]);
    return code;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    child.stdout.destroy();
    // A stopped FFmpeg can outlast yt-dlp by a moment. Signal 0 only asks whether any
    // member of the group is left.
    for (let i = 0; i < 30 && child.pid && process.platform !== "win32"; i++) {
      try {
        process.kill(-child.pid, 0);
      } catch {
        break;
      }
      await sleep(100);
    }
  }
}

function folderBytes(folder: string) {
  let bytes = 0;
  for (const name of readdirSync(folder))
    bytes += statSync(join(folder, name), { throwIfNoEntry: false })?.size ?? 0;
  return bytes;
}

const isMedia = (prefix: Buffer, mime: string) =>
  prefix.length >= 12 &&
  (mime === "video/webm"
    ? prefix.readUInt32BE() === 0x1a45dfa3
    : prefix.toString("ascii", 4, 8) === "ftyp");

// The server runs both tools by these paths. `doctor` proves they start.
export function toolVersions(tools: Tools) {
  const version = (path: string, flag: string) => {
    const result = spawnSync(path, [flag], {
      env: toolEnv(),
      encoding: "utf8",
      timeout: 15_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.status !== 0) throw new Error(`${path} did not run`);
    return result.stdout.split("\n")[0].trim();
  };
  return { ytdlp: version(tools.ytdlp, "--version"), ffmpeg: version(tools.ffmpeg, "-version") };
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
    // A restart abandons staged files and job folders. Never touch unrelated files.
    for (const name of readdirSync(folder))
      if (/^[0-9a-f-]{36}(\.part)?$/.test(name))
        rmSync(join(folder, name), { recursive: true, force: true });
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
    return this.config.videos.has(info.provider + ":" + info.id);
  }

  get(id: string, user: string, token: string) {
    const job = this.jobs.get(id);
    if (job && job.owner === user && job.token === token && job.expires > Date.now()) return job;
  }

  async discard(user: string, bookmark: string) {
    for (const job of this.jobs.values())
      if (job.owner === user && job.bookmark === bookmark) await this.remove(job);
  }

  start(bookmark: BookmarkRecord, token: string, available: number) {
    this.sweep();
    if (bookmark.bucket !== "videos" || !this.eligible(bookmark.url)) return "disabled";
    const active = [...this.jobs.values()];
    // Retry a lost response from this session without preparing the same file twice.
    const previous = active.find(
      (job) =>
        job.owner === bookmark.userId &&
        job.token === token &&
        job.bookmark === bookmark.id &&
        job.status.state !== "failed" &&
        !job.abort.signal.aborted,
    );
    if (previous) return previous.status;
    // One preparation at a time. A finished file waiting for its device holds no slot,
    // only its bytes of the temporary budget.
    if (active.some((job) => job.running)) return "busy";
    const held = active.reduce((n, job) => n + job.status.bytes, 0);
    const disk = statfsSync(this.folder);
    // A merge holds both tracks and the result at once, so it needs twice its bound.
    const copies = videoInfo(bookmark.url)!.provider === "file" ? 1 : 2;
    const room = Math.min(this.config.capacity - held, disk.bavail * disk.bsize - reserve) / copies;
    const max = Math.floor(Math.min(this.config.maxFile, available, room));
    if (max <= 0) return "capacity";
    const id = randomUUID();
    const job: Job = {
      owner: bookmark.userId,
      token,
      bookmark: bookmark.id,
      file: join(this.folder, id + ".part"),
      abort: new AbortController(),
      status: { id, state: "preparing", bytes: 0 },
      expires: Date.now() + IDLE,
      ceiling: Date.now() + CEILING,
    };
    this.jobs.set(id, job);
    job.running = this.prepare(job, bookmark.url, max, available).finally(() => {
      job.running = undefined;
    });
    return job.status;
  }

  private async prepare(job: Job, url: string, max: number, available: number) {
    const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(20 * minute)]);
    const status = job.status;
    try {
      const { mime, sha256 } =
        videoInfo(url)!.provider === "file"
          ? await this.direct(job, url, max, signal)
          : await this.merged(job, videoIdentity(url)!, max, signal);
      status.sha256 = sha256;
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
    job.ceiling = Date.now() + CEILING;
    job.expires = Date.now() + (status.state === "ready" ? IDLE : 2 * minute);
  }

  // A direct file is copied as it arrives, hashed and capped in the same pass.
  private async direct(job: Job, url: string, max: number, signal: AbortSignal) {
    const status = job.status;
    const res = await this.fetch(url, { redirect: "error", signal });
    const mime = res.headers.get("content-type")?.split(";")[0] ?? "";
    const expected = Number(res.headers.get("content-length") ?? 0);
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
    const hash = createHash("sha256");
    let prefix = Buffer.alloc(0);
    // An early quota failure can end the pipeline before an asynchronous
    // open finishes. Own the file before starting and close it before unlinking.
    const output = createWriteStream(job.file, { fd: openSync(job.file, "wx", 0o600) });
    const closed = new Promise<void>((resolve) => output.once("close", resolve));
    try {
      await pipeline(
        Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>),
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
    if ((expected && expected !== status.bytes) || !isMedia(prefix, mime))
      throw new Error("Invalid media");
    return { mime, sha256: hash.digest("hex") };
  }

  // A listed video is downloaded and merged by yt-dlp in a folder of its own. Whatever the
  // run leaves there, a stray track included, goes with the folder.
  private async merged(job: Job, url: string, max: number, signal: AbortSignal) {
    const status = job.status;
    const folder = join(this.folder, status.id);
    mkdirSync(folder, { mode: 0o700 });
    const over = new AbortController();
    // The printed size is a hint, missing or approximate. The folder is the measure.
    const measure = setInterval(() => {
      if (folderBytes(folder) > 2 * max) over.abort();
    }, 1000);
    try {
      const code = await retrieve(
        this.config.tools!,
        url,
        folder,
        AbortSignal.any([signal, over.signal]),
        (bytes) => {
          status.total = bytes;
          if (bytes > max) over.abort();
        },
      );
      if (over.signal.aborted) throw new TooLarge();
      signal.throwIfAborted();
      // A clean exit can still leave no file, as when the broadcast filter skips the video.
      const media = join(folder, "media.mp4");
      const bytes = statSync(media, { throwIfNoEntry: false })?.size ?? 0;
      if (code !== 0 || !bytes) throw new Error("Download failed");
      if (bytes > max) throw new TooLarge();
      const hash = createHash("sha256");
      let prefix = Buffer.alloc(0);
      for await (const chunk of createReadStream(media, { signal })) {
        if (prefix.length < 12)
          prefix = Buffer.concat([prefix, chunk.subarray(0, 12 - prefix.length)]);
        hash.update(chunk);
      }
      if (!isMedia(prefix, "video/mp4")) throw new Error("Invalid media");
      renameSync(media, job.file);
      status.bytes = bytes;
      return { mime: "video/mp4", sha256: hash.digest("hex") };
    } finally {
      clearInterval(measure);
      await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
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
    if (head) return new Response(null, { headers, status: match ? 206 : 200 });
    const file = Readable.toWeb(createReadStream(job.file, { start, end, signal: job.abort.signal }), {
      strategy: { highWaterMark: 2 },
    }) as ReadableStream<Uint8Array>;
    // A slow transfer keeps its file for as long as bytes keep moving.
    const moving = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        job.expires = Math.min(Date.now() + IDLE, job.ceiling);
        controller.enqueue(chunk);
      },
    });
    return new Response(file.pipeThrough(moving), { headers, status: match ? 206 : 200 });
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

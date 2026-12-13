/// <reference lib="dom.asynciterable" />
import type { UrlKeepClient } from "@url-keep/api-client";
import type { Bookmark } from "@url-keep/shared";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { activeScope } from "../offline/db";

export const GB = 1_000_000_000;
export const space = (n: number) =>
  n >= GB ? (n / GB).toFixed(1) + " GB" : Math.ceil(n / 1e6) + " MB";
export type Copy = { id: string; title: string; size: number; mime: string; date: number };
type Transfer = { id: string; received: number; total?: number; error?: string };
export const availableBytes = (limit: number, used: number, storage: StorageEstimate) => {
  const free =
    storage.quota === undefined ? Infinity : storage.quota - (storage.usage ?? 0) - 128e6;
  return Math.max(0, Math.floor(Math.min(limit - used, free)));
};
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function directory(scope: string, create = true) {
  const name = bytesToHex(sha256(new TextEncoder().encode(scope)));
  return (await navigator.storage.getDirectory()).getDirectoryHandle("keep-" + name, { create });
}
export async function clearVideos(scope: string) {
  if (!navigator.storage?.getDirectory) return;
  if (scope === activeScope()) return;
  await navigator.locks.request("url_keep_video:" + scope, async () => {
    if (scope === activeScope()) return;
    const folder = await directory(scope, false);
    await (await navigator.storage.getDirectory()).removeEntry(folder.name, { recursive: true });
  });
}

export class VideoFiles {
  readonly scope = activeScope()!;
  private key = "url_keep_video:" + this.scope;
  copies: Copy[] = [];
  transfer?: Transfer;
  private controller?: AbortController;
  limit = 2 * GB;
  quality = 720;
  confirmed = false;
  eligible = false;
  constructor(
    private client: UrlKeepClient,
    private changed: () => void,
  ) {
    this.read();
  }
  private read() {
    try {
      const state = JSON.parse(localStorage.getItem(this.key) ?? "{}");
      this.limit = state.limit ?? 2 * GB;
      this.quality = state.quality ?? 720;
      this.confirmed = state.confirmed ?? false;
      this.copies = state.copies ?? [];
    } catch {}
  }
  // A second tab can change the allowance while this tab is downloading.
  // Never write a stale copy list when only a preference changed.
  configure(patch: Partial<Pick<VideoFiles, "quality" | "limit" | "confirmed">>) {
    this.read();
    Object.assign(this, patch);
    this.update();
  }
  private update() {
    if (!this.scope || this.scope !== activeScope()) return;
    const { limit, quality, confirmed, copies } = this;
    localStorage.setItem(this.key, JSON.stringify({ limit, quality, confirmed, copies }));
    this.changed();
  }
  get supported() {
    return (
      !!navigator.storage?.getDirectory &&
      !!navigator.locks &&
      typeof FileSystemFileHandle !== "undefined" &&
      "createWritable" in FileSystemFileHandle.prototype
    );
  }
  get used() {
    return this.copies.reduce((n, item) => n + item.size, 0);
  }
  has(id: string) {
    return this.copies.some((item) => item.id === id);
  }
  async available() {
    return availableBytes(this.limit, this.used, await navigator.storage.estimate());
  }
  async reconcile(items: Bookmark[]) {
    this.eligible = items.some((b) => b.downloadable);
    this.changed();
    if (!this.supported || this.scope !== activeScope()) return;
    if (this.controller && !items.some((b) => b.id === this.transfer?.id)) this.cancel();
    await navigator.locks.request(this.key, { ifAvailable: true }, async (lock) => {
      if (!lock || this.scope !== activeScope()) return;
      this.read();
      const folder = await directory(this.scope, false).catch((e) => {
        if (e.name === "NotFoundError") return null;
        throw e;
      });
      const titles = new Map(items.map((b) => [b.id, b.title]));
      const keep: Copy[] = [];
      if (folder) {
        for await (const [name, handle] of folder.entries()) {
          if (handle.kind !== "file") continue;
          const copy = this.copies.find((c) => c.id === name);
          if (
            copy &&
            titles.has(name) &&
            (await (handle as FileSystemFileHandle).getFile()).size === copy.size
          )
            keep.push({ ...copy, title: titles.get(name)! });
          else await folder.removeEntry(name);
        }
      }
      const different =
        keep.length !== this.copies.length || this.copies.some((c) => titles.get(c.id) !== c.title);
      this.copies = keep;
      if (different) this.update();
      else this.changed();
    });
  }
  async file(id: string) {
    const entry = this.copies.find((c) => c.id === id);
    if (!entry) return null;
    const dir = await directory(this.scope, false);
    const file = await (await dir.getFileHandle(id)).getFile();
    if (file.size !== entry.size) throw Error("Incomplete file");
    return file.slice(0, file.size, entry.mime);
  }
  async remove(ids: string[]) {
    await navigator.locks.request(this.key, { ifAvailable: true }, async (lock) => {
      if (!lock) throw Error("Finish or cancel the current download first");
      this.read();
      const dir = await directory(this.scope, false);
      for (const id of ids) {
        if (!this.has(id)) continue;
        await dir.removeEntry(id).catch((e) => {
          if (e.name !== "NotFoundError") throw e;
        });
        this.copies = this.copies.filter((row) => row.id !== id);
      }
      this.update();
    });
  }
  cancel() {
    this.controller?.abort();
    this.transfer = undefined;
    this.changed();
  }
  async download(bookmark: Bookmark) {
    if (this.controller || !bookmark.downloadable) return;
    const controller = new AbortController();
    this.controller = controller;
    const state: Transfer = { id: bookmark.id, received: 0 };
    this.transfer = state;
    this.changed();
    try {
      await navigator.locks.request(this.key, { ifAvailable: true }, async (lock) => {
        if (!lock) throw Error("Another tab is downloading");
        this.read();
        if (this.has(bookmark.id)) return;
        const dir = await directory(this.scope);
        // Some private windows expose the file API but deny writes.
        const probe = await dir.getFileHandle("check", { create: true });
        try {
          await (await probe.createWritable()).abort();
        } catch {
          throw Error("Browser storage unavailable");
        } finally {
          await dir.removeEntry("check").catch(() => {});
        }
        await this.receive(bookmark, state, controller.signal);
      });
      this.transfer = undefined;
    } catch (e) {
      if (!controller.signal.aborted)
        state.error =
          e instanceof DOMException && e.name === "QuotaExceededError"
            ? "Not enough browser storage"
            : e instanceof Error
              ? e.message
              : "Download failed";
    } finally {
      this.controller = undefined;
      this.changed();
    }
  }
  private async receive(bookmark: Bookmark, state: Transfer, signal: AbortSignal) {
    const available = await this.available();
    if (!available) throw Error("Storage limit reached");
    signal.throwIfAborted();
    let job = await this.client.prepareVideo(bookmark.id, this.quality, available);
    try {
      const deadline = Date.now() + 21 * 60000;
      while (job.state === "preparing") {
        signal.throwIfAborted();
        if (Date.now() > deadline) throw Error("Preparation timed out");
        await delay(1000);
        signal.throwIfAborted();
        job = await this.client.videoStatus(job.id, signal);
      }
      if (job.state === "failed")
        throw Error(
          job.error === "device_full"
            ? job.total
              ? "Free up " + space(job.total - available)
              : "Storage limit reached"
            : job.error === "server_full"
              ? "Server storage limit reached"
              : "Video unavailable",
        );
      if (!job.sha256 || !job.mime || !job.bytes || job.bytes > (await this.available()))
        throw Error("Not enough space");
      signal.throwIfAborted();
      state.total = job.bytes;
      this.changed();
      const dir = await directory(this.scope);
      const handle = await dir.getFileHandle(bookmark.id, { create: true });
      const writer = await handle.createWritable().catch(async () => {
        await dir.removeEntry(bookmark.id).catch(() => {});
        throw Error("Browser storage unavailable");
      });
      const hash = sha256.create();
      try {
        for (let attempt = 0; attempt < 3 && state.received < job.bytes; attempt++) {
          signal.throwIfAborted();
          let response;
          try {
            response = await this.client.videoFile(job.id, signal, state.received);
          } catch {
            await delay(600);
            continue;
          }
          if (
            response.status !== (state.received ? 206 : 200) ||
            !response.body ||
            response.headers.get("etag") !== '"' + job.sha256 + '"'
          )
            throw Error("Transfer changed");
          const reader = response.body.getReader();
          try {
            while (true) {
              const next = await reader.read().catch(() => null);
              if (!next || next.done) break;
              signal.throwIfAborted();
              if (
                state.received + next.value.length > job.bytes ||
                this.used + state.received + next.value.length > this.limit
              )
                throw Error("Storage limit reached");
              const previous = Math.floor((state.received * 100) / job.bytes);
              hash.update(next.value);
              await writer.write(next.value);
              state.received += next.value.length;
              if (Math.floor((state.received * 100) / job.bytes) !== previous) this.changed();
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
        }
        if (state.received !== job.bytes || bytesToHex(hash.digest()) !== job.sha256)
          throw Error("Transfer interrupted");
        signal.throwIfAborted();
        await writer.close();
        signal.throwIfAborted();
        this.read();
        if (this.used + job.bytes > this.limit) throw Error("Storage limit reached");
        this.copies.push({
          id: bookmark.id,
          title: bookmark.title,
          size: job.bytes,
          mime: job.mime,
          date: Date.now(),
        });
        this.update();
      } catch (e) {
        await writer.abort().catch(() => {});
        await dir.removeEntry(bookmark.id).catch(() => {});
        this.copies = this.copies.filter((x) => x.id !== bookmark.id);
        throw e;
      }
    } finally {
      await this.client.releaseVideo(job.id).catch(() => {});
    }
  }
}

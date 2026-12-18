import { ApiError, type UrlKeepClient } from "@url-keep/api-client";
import { MANIFEST_BATCH_LIMIT, MANIFEST_FIRST_LIMIT, type ManifestItem, type XThread } from "@url-keep/shared";
import {
  activeScope,
  appendFirstSync,
  getBodyCoverage,
  getOfflineArticle,
  getPrivateStorageGeneration,
  isPrivateStorageGenerationCurrent,
  getOfflineLibrary,
  type LocalLibrary,
  type Change,
  getOfflineSyncState,
  putOfflineArticleBody,
  getOfflineX,
  putOfflineX,
  replaceOfflineManifest,
  requestOfflineCopy,
  setOfflineShareUrl,
  withQueuedChanges,
} from "./db";
import { discardRejected, queueChanges, sendWaiting } from "./outbox";

function quotaExceeded(caught: unknown): boolean {
  return caught instanceof DOMException && caught.name === "QuotaExceededError";
}

type Download<T> = { data: T; stored: boolean };

export class SyncManager {
  private activeSyncPromise: Promise<void> | null = null;
  private hydrationPromise: Promise<void> | null = null;
  private readonly generation = getPrivateStorageGeneration();
  private readonly downloads = new Map<string, Promise<Download<string> | undefined>>();
  private hydrateAgain = false;
  private threadDownloads = new Map<string, Promise<Download<XThread>>>();
  private library?: Promise<LocalLibrary>;
  private snapshot?: LocalLibrary;
  private libraryReadFailed = false;
  private channel?: BroadcastChannel;

  constructor(
    private readonly client: UrlKeepClient,
    private readonly onPartialCoverage: (partial: boolean) => void = () => {},
    private full = false,
    private readonly onCoverage: (counts: { stored: number; total: number }) => void = () => {},
    private readonly audio = false,
    private readonly onChange: () => void = () => {},
  ) {}

  // Keep a second tab up to date even when the server revision hasn't changed (e.g. offline).
  listen() {
    if (typeof BroadcastChannel === "undefined" || !activeScope()) return;
    const channel = this.channel = new BroadcastChannel("url-keep:library:" + activeScope());
    channel.onmessage = ({ data }) => {
      if (data === "changed") this.invalidate(false);
      else if (typeof data?.copy === "string" && this.library)
        void this.downloaded(data.copy, false).catch(() => {});
    };
    return () => {
      channel.close();
      if (this.channel === channel) this.channel = undefined;
    };
  }

  peekLibrary() { return this.snapshot; }

  private invalidate(notify = true, updated?: LocalLibrary, refreshView = true) {
    this.library = updated && Promise.resolve(updated);
    this.snapshot = updated;
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    if (refreshView) {
      this.libraryReadFailed = false;
      this.onChange();
    }
    if (notify) this.channel?.postMessage("changed");
  }

  async queue(changes: Change[]) {
    const added = await queueChanges(changes, this.generation);
    this.invalidate(true, this.snapshot && withQueuedChanges(this.snapshot, added));
  }

  async dismiss(key: number) {
    await discardRejected(key, this.generation);
    this.invalidate();
  }

  async requestDownload(bookmarkId: string, online = false) {
    await this.rememberRequest(bookmarkId);
    // A user-picked copy has a known immutable ID. Don't wait for the next manifest poll.
    if (online) this.startHydration();
  }

  // A browser can still report a working connection when the article request fails.
  // Keep a durable request without immediately rerunning the failing reader effect.
  async readCopy<T>(bookmarkId: string, online: boolean, transfer: () => Promise<T>): Promise<T> {
    if (online) {
      try { return await transfer(); }
      catch (error) {
        if (!(error instanceof ApiError) || (error.status < 500 && ![0, 408, 429].includes(error.status))) throw error;
      }
    }
    await this.rememberRequest(bookmarkId, true);
    throw new Error("This copy will download when you reconnect.");
  }

  private async rememberRequest(bookmarkId: string, inReader = false) {
    if (!isPrivateStorageGenerationCurrent(this.generation)) throw new Error("Library changed");
    const requested = await requestOfflineCopy(bookmarkId, this.generation);
    if (requested && isPrivateStorageGenerationCurrent(this.generation)) {
      const local = this.snapshot;
      const updated = local?.state ? { ...local, state: { ...local.state, requested } } : undefined;
      this.invalidate(true, updated, !inReader);
    }
  }

  setFullLibrary(enabled: boolean) {
    this.full = enabled;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    this.startHydration();
  }

  async syncOnce(): Promise<void> {
    if (this.activeSyncPromise) return this.activeSyncPromise;
    this.activeSyncPromise = this.sync().finally(() => {
      this.activeSyncPromise = null;
    });
    return this.activeSyncPromise;
  }

  // A mutation can finish while a foreground revision check is still in flight.
  async syncAfterMutation(): Promise<void> {
    await this.activeSyncPromise?.catch(() => {});
    await this.syncOnce();
  }

  private async sync(): Promise<void> {
    await this.pull();
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    if (await sendWaiting(this.client, this.generation, () => this.invalidate())) await this.pull();
    this.startHydration();
  }

  private async pull() {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (await this.tryStableSync(attempt === 0)) return;
    }
    throw new Error("metadata snapshot changed while syncing");
  }

  private async tryStableSync(resume: boolean): Promise<boolean> {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return true;
    const local = await getOfflineSyncState();
    if (!isPrivateStorageGenerationCurrent(this.generation)) return true;
    const since = local?.accepted_revision ?? local?.base_revision;
    const { revision: start, changes } = await this.client.getSyncRevision(since);
    if (!isPrivateStorageGenerationCurrent(this.generation)) return true;
    if (local?.accepted_revision === start) {
      // Another tab may have installed the current revision since we last read the list.
      if (this.library && (await this.library).state?.accepted_revision !== start) this.invalidate(false);
      return true;
    }

    if (changes && changes.since === since && start > since) {
      const { items, removed } = changes;
      const ids = [...removed, ...items.map(item => item.bookmark.id)];
      const copies = items.flatMap(item => item.article ? [item.article.id] : []);
      if (ids.length > 0 && ids.length <= MANIFEST_FIRST_LIMIT &&
          ids.length === new Set(ids).size && copies.length === new Set(copies).size) {
        if (!await replaceOfflineManifest(items, start, this.generation, changes)) return false;
        this.installed();
        return true;
      }
    }

    const items = new Map<string, ManifestItem>();
    const articleIds = new Set<string>();
    const seenCursors = new Set<string>();
    const initial = resume && local?.initial?.revision === start ? local.initial : undefined;
    let cursor = initial?.cursor;
    let appending = !!initial;
    let published = 0;
    if (initial) this.startHydration();
    do {
      const limit = cursor ? MANIFEST_BATCH_LIMIT : MANIFEST_FIRST_LIMIT;
      const response = await this.client.getManifest(cursor, limit);
      if (!isPrivateStorageGenerationCurrent(this.generation)) return true;
      if (response.items.length > limit) {
        throw new Error("manifest page exceeded its limit");
      }
      if (response.revision !== start) return false;
      for (const item of response.items) {
        if (items.has(item.bookmark.id)) {
          throw new Error("manifest returned a duplicate bookmark");
        }
        if (item.article) {
          if (articleIds.has(item.article.id)) throw new Error("manifest returned a duplicate article");
          articleIds.add(item.article.id);
        }
        items.set(item.bookmark.id, item);
      }
      if (response.next_cursor) {
        if (!response.items.length || response.next_cursor === cursor || seenCursors.has(response.next_cursor)) {
          throw new Error("manifest returned a repeated cursor");
        }
        seenCursors.add(response.next_cursor);
      }
      if (appending || (!local && !cursor && response.next_cursor)) {
        const appended = await appendFirstSync(response.items, start, cursor, response.next_cursor, this.generation);
        if (!appended && appending) return false;
        appending = appended;
        if (appending && !response.next_cursor) {
          this.installed();
          return true;
        }
        // Show the first page and fetch its text right away. Throttle later renders on large imports.
        if (appending && Date.now() - published >= 1500) {
          this.invalidate();
          if (!published && !initial) this.startHydration();
          published = Date.now();
        }
      }
      cursor = response.next_cursor || undefined;
    } while (cursor);

    if (!isPrivateStorageGenerationCurrent(this.generation)) return true;
    await replaceOfflineManifest([...items.values()], start, this.generation);
    this.installed();
    return true;
  }

  private installed() {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    this.invalidate();
    if (this.audio) {
      void Promise.all([this.getLibrary(), import("../audio/offline-audio")])
        .then(([snapshot, mod]) => {
          if (isPrivateStorageGenerationCurrent(this.generation))
            return mod.retainCurrentNarrations(snapshot.narrations);
        })
        .catch(() => {});
    }
  }

  private startHydration() {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    if (this.hydrationPromise) {
      this.hydrateAgain = true;
      return;
    }
    this.hydrationPromise = this.hydrateMissingBodies()
      .catch(() => {
        this.onPartialCoverage(true);
      })
      .finally(() => {
        this.hydrationPromise = null;
        if (this.hydrateAgain) {
          this.hydrateAgain = false;
          this.startHydration();
        }
      });
  }

  async reportCoverage() {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    try {
      const { stored, total } = await getBodyCoverage(0, await this.getLibrary());
      if (isPrivateStorageGenerationCurrent(this.generation)) this.onCoverage({ stored, total });
    } catch {
      this.onPartialCoverage(true);
    }
  }

  private async hydrateMissingBodies() {
    const startedFull = this.full;
    const { missing, stored, total } = await getBodyCoverage(startedFull ? Infinity : 20, await this.getLibrary());
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    let count = stored;
    this.onCoverage({ stored, total });
    this.onPartialCoverage(false);
    let index = 0;
    let stop = false;
    let serverFailures = 0;
    let lastUpdate = 0;
    await Promise.all(
      Array.from({ length: Math.min(2, missing.length) }, async () => {
        while (
          !stop &&
          !this.hydrateAgain &&
          (!startedFull || this.full) &&
          index < missing.length &&
          isPrivateStorageGenerationCurrent(this.generation)
        ) {
          const meta = missing[index++];
          try {
            const copy = meta.thread
              ? await this.hydrateThread(meta.bookmark_id, meta.id)
              : await this.hydrateArticle(meta.id);
            if (!copy || !isPrivateStorageGenerationCurrent(this.generation)) return;
            if (!copy.stored) { stop = true; return; }
            serverFailures = 0;
            if (!meta.updating) count++;
            if (Date.now() - lastUpdate >= 250) {
              this.onCoverage({ stored: count, total });
              lastUpdate = Date.now();
            }
          } catch (caught) {
            this.onPartialCoverage(true);
            if (quotaExceeded(caught)) stop = true;
            if (caught instanceof ApiError) {
              // Skip an isolated broken copy. A failing origin should only get a handful
              // of requests, even when all downloads are enabled on a large library.
              if ([0, 401, 408, 429].includes(caught.status)) stop = true;
              if (caught.status >= 500 && ++serverFailures >= 3) stop = true;
            }
          }
        }
      }),
    );
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    if (missing.length) await this.reportCoverage();
  }

  private async downloaded(id: string, notify = true) {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    const local = await this.getLibrary();
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    const saves = local.copies.get(id) ?? [];
    for (const bookmark of saves) local.ids.add(bookmark);
    local.updating.delete(id);
    // Let a reader still open on an interrupted download show it as soon as it arrives,
    // even if neither the online signal nor the manifest revision ever changed.
    if (local.state?.requested?.some(bookmark => saves.includes(bookmark))) this.onChange();
    if (notify) this.channel?.postMessage({ copy: id });
    if (typeof window !== "undefined") window.dispatchEvent(new Event("url-keep:copy-ready"));
  }

  async getThread(bookmarkId: string) {
    if (isPrivateStorageGenerationCurrent(this.generation)) return getOfflineX(bookmarkId);
  }

  // Reading the response can succeed even when saving it fails. Keep the current
  // reader usable, but never advertise that copy as downloaded or keep prefetching.
  private async storeCopy<T>(id: string, data: T, save: () => Promise<boolean>): Promise<Download<T>> {
    try {
      if (!await save()) throw new Error("Copy changed");
    } catch (error) {
      if (!quotaExceeded(error) || !isPrivateStorageGenerationCurrent(this.generation)) throw error;
      this.onPartialCoverage(true);
      return { data, stored: false };
    }
    await this.downloaded(id);
    if (!isPrivateStorageGenerationCurrent(this.generation)) throw new Error("Library changed");
    return { data, stored: true };
  }

  async hydrateThread(bookmarkId: string, version: string): Promise<Download<XThread>> {
    if (!isPrivateStorageGenerationCurrent(this.generation)) throw new Error("Library changed");
    const active = this.threadDownloads.get(version);
    if (active) return active;
    const download = this.client.getXThread(bookmarkId, version).then(async thread => {
      if (thread.version !== version || !isPrivateStorageGenerationCurrent(this.generation))
        throw new Error("Thread changed");
      return this.storeCopy(version, thread, () => putOfflineX(bookmarkId, thread, this.generation));
    }).finally(() => this.threadDownloads.delete(version));
    this.threadDownloads.set(version, download);
    return download;
  }

  async hydrateArticle(articleId: string): Promise<Download<string> | undefined> {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    const active = this.downloads.get(articleId);
    if (active) return active;
    const download = this.client
      .getArticleBody(articleId)
      .then(async (html) => {
        if (!isPrivateStorageGenerationCurrent(this.generation)) return;
        return this.storeCopy(articleId, html, () => putOfflineArticleBody(articleId, html, this.generation));
      })
      .finally(() => this.downloads.delete(articleId));
    this.downloads.set(articleId, download);
    return download;
  }

  getLibrary(showRecent?: (page: LocalLibrary) => void) {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return Promise.reject(new Error("Library changed"));
    if (!this.library) {
      const read = getOfflineLibrary(showRecent && (page => {
        if (this.library === read && isPrivateStorageGenerationCurrent(this.generation)) showRecent(page);
      }));
      this.library = read;
      void read.then(snapshot => {
        if (this.library !== read) return;
        this.snapshot = snapshot;
        // A retry can recover the local list without installing a new server revision.
        if (this.libraryReadFailed && isPrivateStorageGenerationCurrent(this.generation)) {
          this.libraryReadFailed = false;
          this.onChange();
        }
      }, () => {
        if (this.library !== read) return;
        this.library = undefined;
        this.libraryReadFailed = true;
      });
    }
    return this.library;
  }

  async getBookmarks() {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return [];
    return (await this.getLibrary()).items;
  }

  async getArticle(bookmarkId: string) {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return null;
    return getOfflineArticle(bookmarkId);
  }

  async setShareUrl(bookmarkId: string, articleId: string | null, shareUrl: string | null) {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    await setOfflineShareUrl(bookmarkId, articleId, shareUrl, this.generation);
    this.invalidate();
  }

  async waitForHydrationForTests() {
    while (this.hydrationPromise) await this.hydrationPromise;
  }
}

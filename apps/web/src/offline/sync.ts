import { ApiError, type UrlKeepClient } from "@url-keep/api-client";
import { MANIFEST_MAX_LIMIT, type ManifestItem, type XThread } from "@url-keep/shared";
import {
  deleteUnreferencedBodies,
  getBodyCoverage,
  getOfflineArticle,
  getPrivateStorageGeneration,
  isPrivateStorageGenerationCurrent,
  getOfflineBookmarks,
  getOfflineSyncState,
  getReadyNarrations,
  putOfflineArticleBody,
  getOfflineX,
  putOfflineX,
  replaceOfflineManifest,
  setOfflineShareUrl,
} from "./db";

function quotaExceeded(caught: unknown): boolean {
  return caught instanceof DOMException && caught.name === "QuotaExceededError";
}

export class SyncManager {
  private activeSyncPromise: Promise<void> | null = null;
  private hydrationPromise: Promise<void> | null = null;
  private readonly generation = getPrivateStorageGeneration();
  private readonly downloads = new Map<string, Promise<void>>();
  private hydrateAgain = false;
  private threadDownloads = new Map<string, Promise<XThread>>();

  constructor(
    private readonly client: UrlKeepClient,
    private readonly onPartialCoverage: (partial: boolean) => void = () => {},
    private full = false,
    private readonly onCoverage: (counts: { stored: number; total: number }) => void = () => {},
    private readonly audio = false,
  ) {}
  setFullLibrary(enabled: boolean) {
    this.full = enabled;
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
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (await this.tryStableSync()) return;
    }
    throw new Error("metadata snapshot changed while syncing");
  }

  private async tryStableSync(): Promise<boolean> {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return true;
    const start = (await this.client.getSyncRevision()).revision;
    if (!isPrivateStorageGenerationCurrent(this.generation)) return true;
    const local = await getOfflineSyncState();
    if (local?.accepted_revision === start) {
      this.startHydration();
      return true;
    }

    const items = new Map<string, ManifestItem>();
    const articleIds = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const response = await this.client.getManifest(cursor, MANIFEST_MAX_LIMIT);
      if (response.items.length > MANIFEST_MAX_LIMIT) {
        throw new Error("manifest page exceeded its limit");
      }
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
      if (!response.next_cursor) {
        cursor = undefined;
      } else {
        if (seenCursors.has(response.next_cursor)) {
          throw new Error("manifest returned a repeated cursor");
        }
        seenCursors.add(response.next_cursor);
        cursor = response.next_cursor;
      }
    } while (cursor);

    const end = (await this.client.getSyncRevision()).revision;
    if (start !== end) return false;
    if (!isPrivateStorageGenerationCurrent(this.generation)) return true;
    await replaceOfflineManifest([...items.values()], end, this.generation);
    if (!isPrivateStorageGenerationCurrent(this.generation)) return true;
    this.startHydration();
    if (this.audio)
      void Promise.all([getReadyNarrations(), import("../audio/offline-audio")])
        .then(([rows, mod]) => {
          if (isPrivateStorageGenerationCurrent(this.generation))
            return mod.retainCurrentNarrations(rows);
        })
        .catch(() => {});
    return true;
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
      const { stored, total } = await getBodyCoverage();
      if (isPrivateStorageGenerationCurrent(this.generation)) this.onCoverage({ stored, total });
    } catch {
      this.onPartialCoverage(true);
    }
  }

  private async hydrateMissingBodies() {
    const startedFull = this.full;
    const { missing, stored, total } = await getBodyCoverage(startedFull ? Infinity : 20);
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    let count = stored;
    this.onCoverage({ stored, total });
    this.onPartialCoverage(false);
    let index = 0;
    let stop = false;
    await Promise.all(
      Array.from({ length: Math.min(2, missing.length) }, async () => {
        while (
          !stop &&
          (!startedFull || this.full) &&
          index < missing.length &&
          isPrivateStorageGenerationCurrent(this.generation)
        ) {
          const meta = missing[index++];
          try {
            if (meta.thread) await this.hydrateThread(meta.bookmark_id, meta.id);
            else await this.hydrateArticle(meta.id);
            if (!isPrivateStorageGenerationCurrent(this.generation)) return;
            this.onCoverage({ stored: ++count, total });
          } catch (caught) {
            this.onPartialCoverage(true);
            if (
              quotaExceeded(caught) ||
              (caught instanceof ApiError && (caught.status === 0 || caught.status === 401))
            )
              stop = true;
          }
        }
      }),
    );
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    if (missing.length) await this.reportCoverage();
    if (isPrivateStorageGenerationCurrent(this.generation))
      await deleteUnreferencedBodies(25).catch(() => 0);
  }

  async getThread(bookmarkId: string) {
    if (isPrivateStorageGenerationCurrent(this.generation)) return getOfflineX(bookmarkId);
  }

  async hydrateThread(bookmarkId: string, version: string): Promise<XThread> {
    if (!isPrivateStorageGenerationCurrent(this.generation)) throw new Error("Library changed");
    const active = this.threadDownloads.get(version);
    if (active) return active;
    const download = this.client.getXThread(bookmarkId, version).then(async thread => {
      if (thread.version !== version || !isPrivateStorageGenerationCurrent(this.generation) ||
          !await putOfflineX(bookmarkId, thread, this.generation))
        throw new Error("Thread changed");
      if (typeof window !== "undefined" && isPrivateStorageGenerationCurrent(this.generation))
        window.dispatchEvent(new Event("url-keep:x-ready"));
      return thread;
    }).finally(() => this.threadDownloads.delete(version));
    this.threadDownloads.set(version, download);
    return download;
  }

  async hydrateArticle(articleId: string): Promise<void> {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    const active = this.downloads.get(articleId);
    if (active) return active;
    const download = this.client
      .getArticleBody(articleId)
      .then((html) => {
        if (isPrivateStorageGenerationCurrent(this.generation))
          return putOfflineArticleBody(articleId, html, this.generation);
      })
      .finally(() => this.downloads.delete(articleId));
    this.downloads.set(articleId, download);
    return download;
  }

  async getBookmarks() {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return [];
    return getOfflineBookmarks();
  }

  async getArticle(bookmarkId: string) {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return null;
    return getOfflineArticle(bookmarkId);
  }

  async setShareUrl(bookmarkId: string, articleId: string | null, shareUrl: string | null) {
    if (!isPrivateStorageGenerationCurrent(this.generation)) return;
    await setOfflineShareUrl(bookmarkId, articleId, shareUrl, this.generation);
  }

  async waitForHydrationForTests() {
    while (this.hydrationPromise) await this.hydrationPromise;
  }
}

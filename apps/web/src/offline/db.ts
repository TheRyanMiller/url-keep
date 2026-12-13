import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { ArticleMetadata, Bookmark, ManifestItem, ReadyNarrationSummary } from "@url-keep/shared";

let scope: string | null = null;
export function storageScope(origin: string, instance: { id: string; epoch: string }, userId: string) {
  return JSON.stringify([origin, instance.id, instance.epoch, userId]);
}
export function bindPrivateStorage(next: string | null) {
  if (next === scope) return;
  invalidatePrivateStorage();
  const old = dbPromise;
  dbPromise = null;
  scope = next;
  void old?.then((db) => db.close()).catch(() => {});
}
export function audioCacheName() {
  if (!scope) throw new Error("No active library");
  return "url-keep-audio:" + scope;
}
export function clearDetachedStorage(old: string) {
  if (scope === old) return;
  indexedDB.deleteDatabase("url-keep:" + old);
  if (typeof caches !== "undefined") void caches.delete("url-keep-audio:" + old).catch(() => {});
  try {
    for (const key of Object.keys(localStorage)) {
      if (
        key.startsWith("url_keep_audio_position:" + old + ":") ||
        key === "download-all:" + old ||
        key === "url_keep_video:" + old ||
        key === "url_keep_watch:" + old ||
        key === "url_keep_reading:" + old
      )
        localStorage.removeItem(key);
    }
  } catch {}
}
export function activeScope() {
  return scope;
}

export type OfflineArticleMeta = ArticleMetadata & {
  bookmark_id: string;
  narration: ReadyNarrationSummary | null;
};

export type OfflineArticleBody = {
  article_id: string;
  content_html: string;
};

export type OfflineArticle = OfflineArticleMeta & {
  bookmark: Bookmark;
  content_html: string | null;
};

export type OfflineSyncState = {
  key: "state";
  accepted_revision: number | null;
};

export const OFFLINE_AUDIO_LIMITS = [250, 500, 1024].map((megabytes) => megabytes * 1024 * 1024) as [
  number,
  number,
  number,
];

export type AudioSettings = {
  key: "audio";
  enabled: boolean;
  byte_limit: number;
};

export type OfflineAudioRecord = {
  narration_id: string;
  article_id: string;
  cache_key: string;
  sha256: string;
  byte_size: number;
  last_accessed_at: string;
};

interface OfflineDBSchema extends DBSchema {
  bookmarks: {
    key: string;
    value: Bookmark;
  };
  article_meta: {
    key: string;
    value: OfflineArticleMeta;
    indexes: {
      "by-article": string;
    };
  };
  article_bodies: {
    key: string;
    value: OfflineArticleBody;
  };
  sync_meta: {
    key: string;
    value: OfflineSyncState;
  };
  audio_settings: {
    key: "audio";
    value: AudioSettings;
  };
  offline_audio: {
    key: string;
    value: OfflineAudioRecord;
    indexes: {
      "by-accessed": string;
    };
  };
}

let dbPromise: Promise<IDBPDatabase<OfflineDBSchema>> | null = null;
let privateStorageGeneration = 0;

export function getPrivateStorageGeneration(): number {
  return privateStorageGeneration;
}

export function isPrivateStorageGenerationCurrent(generation: number): boolean {
  return generation === privateStorageGeneration;
}

function notifyBlockedUpgrade() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("url-keep:database-blocked", {
        detail: "Close other URL Keep tabs, then reload to finish the offline database upgrade.",
      }),
    );
  }
}

export function getOfflineDb() {
  if (!scope) throw new Error("No active library");
  const identity = scope;
  dbPromise ??= openDB<OfflineDBSchema>("url-keep:" + identity, 1, {
    upgrade(db) {
      db.createObjectStore("bookmarks", { keyPath: "id" });
      db.createObjectStore("sync_meta", { keyPath: "key" });
      db.createObjectStore("audio_settings", { keyPath: "key" });
      const audio = db.createObjectStore("offline_audio", { keyPath: "narration_id" });
      audio.createIndex("by-accessed", "last_accessed_at");
      const meta = db.createObjectStore("article_meta", { keyPath: "bookmark_id" });
      meta.createIndex("by-article", "id", { unique: true });
      db.createObjectStore("article_bodies", { keyPath: "article_id" });
    },
    blocked: notifyBlockedUpgrade,
    blocking(_currentVersion, _blockedVersion, event) {
      (event.target as IDBDatabase | null)?.close();
      if (identity === scope) dbPromise = null;
    },
    terminated() {
      if (identity === scope) dbPromise = null;
    },
  });
  return dbPromise;
}

export async function closeOfflineDb() {
  const db = await dbPromise;
  db?.close();
  dbPromise = null;
}

export type LibraryBookmark = Bookmark & {
  wordCount: number;
  articleId: string | null;
  // Possibly only the part before a paywall or sign-up.
  preview: boolean;
};

function withArticleStatus(bookmark: Bookmark, meta?: OfflineArticleMeta): LibraryBookmark {
  return {
    ...bookmark,
    articleId: meta?.id ?? null,
    wordCount: meta?.word_count ?? 0,
    preview: meta?.preview ?? false,
  };
}

export async function getOfflineBookmarks(): Promise<LibraryBookmark[]> {
  const db = await getOfflineDb();
  const [bookmarks, metadata] = await Promise.all([db.getAll("bookmarks"), db.getAll("article_meta")]);
  const byBookmark = new Map(metadata.map((item) => [item.bookmark_id, item]));
  return bookmarks
    .map((bookmark) => withArticleStatus(bookmark, byBookmark.get(bookmark.id)))
    .sort((left, right) => {
      const byDate = right.created_at.localeCompare(left.created_at);
      return byDate !== 0 ? byDate : right.id.localeCompare(left.id);
    });
}

// Keep the bookmark, copy ID and text from one revision during a background sync.
export async function getOfflineArticle(bookmarkId: string): Promise<OfflineArticle | null> {
  const db = await getOfflineDb();
  const tx = db.transaction(["bookmarks", "article_meta", "article_bodies"]);
  const [bookmark, meta] = await Promise.all([
    tx.objectStore("bookmarks").get(bookmarkId),
    tx.objectStore("article_meta").get(bookmarkId),
  ]);
  if (!meta || !bookmark) return null;
  const body = await tx.objectStore("article_bodies").get(meta.id);
  return { ...meta, bookmark, content_html: body?.content_html ?? null };
}

export async function getOfflineSyncState(): Promise<OfflineSyncState | null> {
  return (await (await getOfflineDb()).get("sync_meta", "state")) ?? null;
}

export async function replaceOfflineManifest(
  items: ManifestItem[],
  revision: number,
  generation = privateStorageGeneration,
) {
  const db = await getOfflineDb();
  if (!isPrivateStorageGenerationCurrent(generation)) return;
  const tx = db.transaction(["bookmarks", "article_meta", "sync_meta"], "readwrite");
  await Promise.all([tx.objectStore("bookmarks").clear(), tx.objectStore("article_meta").clear()]);
  for (const item of items) {
    await tx.objectStore("bookmarks").put(item.bookmark);
    if (item.article) {
      await tx.objectStore("article_meta").put({
        ...item.article,
        bookmark_id: item.bookmark.id,
        narration: item.narration,
      });
    }
  }
  await tx.objectStore("sync_meta").put({
    key: "state",
    accepted_revision: revision,
  });
  await tx.done;
}

// A reader link made or turned off on this device. The next manifest replaces the row.
export async function setOfflineShareUrl(
  bookmarkId: string,
  articleId: string | null,
  shareUrl: string | null,
  generation = privateStorageGeneration,
) {
  const db = await getOfflineDb();
  if (!isPrivateStorageGenerationCurrent(generation)) return;
  const tx = db.transaction(["bookmarks", "article_meta", "sync_meta"], "readwrite");
  const bookmarks = tx.objectStore("bookmarks");
  const bookmark = await bookmarks.get(bookmarkId);
  const article = await tx.objectStore("article_meta").get(bookmarkId);
  if (bookmark && (article?.id ?? null) === articleId) {
    await bookmarks.put({ ...bookmark, share_url: shareUrl });
    // Another tab may already have synced a later revoke. This edited row
    // no longer represents that revision, even when the server hasn't changed.
    await tx.objectStore("sync_meta").put({ key: "state", accepted_revision: null });
  }
  await tx.done;
}

export async function putOfflineArticleBody(
  articleId: string,
  contentHtml: string,
  generation = privateStorageGeneration,
) {
  const db = await getOfflineDb();
  if (!isPrivateStorageGenerationCurrent(generation)) return;
  await db.put("article_bodies", {
    article_id: articleId,
    content_html: contentHtml,
  });
}

export async function getBodyCoverage(downloadLimit = 0) {
  const db = await getOfflineDb();
  const metadata = await db.getAll("article_meta");
  const bodies = new Set(await db.getAllKeys("article_bodies"));
  const all = metadata.filter((meta) => meta.status === "complete");
  const target = downloadLimit
    ? all.sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, downloadLimit)
    : [];
  return {
    total: all.length,
    stored: all.filter((item) => bodies.has(item.id)).length,
    missing: target.filter((meta) => !bodies.has(meta.id)),
  };
}

export async function deleteUnreferencedBodies(limit = 25): Promise<number> {
  const db = await getOfflineDb();
  const metadata = await db.getAll("article_meta");
  const referenced = new Set(metadata.map((item) => item.id));
  const keys = await db.getAllKeys("article_bodies");
  const stale = keys.filter((key) => !referenced.has(key)).slice(0, limit);
  const tx = db.transaction("article_bodies", "readwrite");
  for (const key of stale) await tx.store.delete(key);
  await tx.done;
  return stale.length;
}

export async function getOfflineReadableBookmarkIds(): Promise<Set<string>> {
  const db = await getOfflineDb();
  const metadata = await db.getAll("article_meta");
  const bodies = new Set(await db.getAllKeys("article_bodies"));
  return new Set(
    metadata
      .filter((meta) => meta.status === "complete" && bodies.has(meta.id))
      .map((meta) => meta.bookmark_id),
  );
}

export async function getReadyNarrations(): Promise<ReadyNarrationSummary[]> {
  return (await (await getOfflineDb()).getAll("article_meta"))
    .map((item) => item.narration)
    .filter((item): item is ReadyNarrationSummary => item !== null);
}

export function invalidatePrivateStorage() {
  privateStorageGeneration += 1;
}

export async function clearOfflineData() {
  invalidatePrivateStorage();
  const db = await getOfflineDb();
  const tx = db.transaction(
    ["bookmarks", "article_meta", "article_bodies", "sync_meta", "offline_audio"],
    "readwrite",
  );
  await Promise.all([
    tx.objectStore("bookmarks").clear(),
    tx.objectStore("article_meta").clear(),
    tx.objectStore("article_bodies").clear(),
    tx.objectStore("sync_meta").clear(),
    tx.objectStore("offline_audio").clear(),
  ]);
  await tx.done;
  if (typeof caches !== "undefined") {
    await caches.delete(audioCacheName());
  }
}

import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { CreateBookmarkRequest } from "@url-keep/shared";
import { xHasCopy, type XThread, type ArticleMetadata, type Bookmark, type ManifestItem, type ReadyNarrationSummary } from "@url-keep/shared";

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

function retainPendingWatchRows(key: string) {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null");
    const rows = data?.rows.filter(([, point]: [string, { pending?: boolean }]) => point.pending);
    if (!rows?.length) return false;
    // A new login has to fetch acknowledged positions from the beginning.
    localStorage.setItem(key, JSON.stringify({ cursor: 0, rows }));
    return true;
  } catch {
    return false;
  }
}

export function clearDetachedStorage(old: string, keepPending = false) {
  if (scope === old) return;
  if (keepPending) {
    // Leave the queue in its original, account- and epoch-specific database.
    // Copying it out before deleting the database could lose edits from another tab.
    void openPrivateDb(old).then(async db => {
      try {
        const stores = Array.from(db.objectStoreNames).filter(name => name !== "outbox");
        const tx = db.transaction(stores, "readwrite");
        await Promise.all([tx.done, ...stores.map(name => tx.objectStore(name).clear())]);
      } finally {
        db.close();
      }
    }).catch(() => {});
  } else indexedDB.deleteDatabase("url-keep:" + old);
  if (typeof caches !== "undefined") void caches.delete("url-keep-audio:" + old).catch(() => {});
  try {
    for (const key of Object.keys(localStorage)) {
      if (keepPending && key === "url_keep_watch:" + old && retainPendingWatchRows(key)) continue;
      if (
        key.startsWith("url_keep_audio_position:" + old + ":") ||
        key === "url_keep_audio_track:" + old ||
        key === "download-all:" + old ||
        key === "url_keep_watch:" + old ||
        key === "url_keep_x_position:" + old ||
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
  // One last readable version of this same bookmark, only until its replacement is on disk.
  previous?: ArticleMetadata;
};

export type OfflineArticleBody = {
  article_id: string;
  content_html: string;
};

export type OfflineArticle = OfflineArticleMeta & {
  bookmark: Bookmark;
  content_html: string | null;
  updating?: string;
};

export type OfflineSyncState = {
  key: "state";
  accepted_revision: number | null;
  // Acknowledged local edits are visible before the next verified snapshot.
  base_revision?: number;
  // Only a new device may show a partial library. Never replace a complete one with a prefix.
  initial?: { revision: number; cursor: string };
  // Just row IDs. At launch, read their current metadata and any unsent edits together.
  recent?: string[];
  // Explicit requests are bookmark IDs. They survive version changes outside the recent window.
  requested?: string[];
  refresh_x?: string[];
  refresh_articles?: string[];
};

export type Change =
  | { kind: "save"; input: CreateBookmarkRequest }
  | { kind: "rename"; id: string; original: string; title: string }
  | { kind: "delete"; id: string; original: string; articleId: string | null };

export type PendingChange = Change & { key?: number; queued: string; problem?: string };

function localEdits(changes: PendingChange[]) {
  const edits = new Map<string, PendingChange>();
  for (const change of changes) {
    if (!change.problem && change.kind !== "save") edits.set(change.id, change);
  }
  return <T extends Bookmark>(bookmark: T): T | null => {
    const change = edits.get(bookmark.id);
    if (change?.kind === "delete") return null;
    if (change?.kind !== "rename") return bookmark;
    return { ...bookmark, title: change.title, title_source: "user" as const, updated_at: change.queued };
  };
}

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
  outbox: {
    key: number;
    value: PendingChange;
  };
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
  x_threads: {
    key: string;
    value: XThread;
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
  return dbPromise ??= openPrivateDb(scope);
}

function openPrivateDb(identity: string) {
  return openDB<OfflineDBSchema>("url-keep:" + identity, 3, {
    upgrade(db, previous, _next, tx) {
      db.createObjectStore("outbox", { keyPath: "key", autoIncrement: true });
      if (previous >= 2) return;
      db.createObjectStore("x_threads", { keyPath: "version" });
      if (previous >= 1) {
        // An older client may have discarded optional X fields at this revision.
        void tx.objectStore("sync_meta").clear();
        return;
      }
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
}

export async function closeOfflineDb() {
  const db = await dbPromise;
  db?.close();
  dbPromise = null;
}

export type LibraryBookmark = Bookmark & {
  wordCount: number;
  author?: string | null;
  articleId: string | null;
  // Possibly only the part before a paywall or sign-up.
  preview: boolean;
};

function withArticleStatus(bookmark: Bookmark, meta?: OfflineArticleMeta): LibraryBookmark {
  return {
    ...bookmark,
    articleId: meta?.id ?? null,
    wordCount: meta?.word_count ?? 0,
    author: meta?.author,
    preview: meta?.preview ?? false,
  };
}

async function rememberRecent(db: IDBPDatabase<OfflineDBSchema>, revision: number, recent: string[]) {
  const tx = db.transaction("sync_meta", "readwrite");
  const state = await tx.store.get("state");
  if (state?.accepted_revision === revision && !state.recent)
    await Promise.all([tx.store.put({ ...state, recent }), tx.done]);
}

// Only the visible list can use a prefix. Sync, downloads and history always wait for the
// complete snapshot. Both reads use the same transaction, including edits in the outbox.
export async function getOfflineLibrary(showRecent?: (page: LocalLibrary) => void) {
  const db = await getOfflineDb();
  const tx = db.transaction(["bookmarks", "article_meta", "article_bodies", "x_threads", "outbox", "sync_meta"]);
  const rows = tx.objectStore("bookmarks");
  const articles = tx.objectStore("article_meta");
  const shared = Promise.all([
    tx.objectStore("sync_meta").get("state"),
    tx.objectStore("outbox").getAll(),
    tx.objectStore("article_bodies").getAllKeys(),
    tx.objectStore("x_threads").getAllKeys(),
  ]);
  if (showRecent) {
    const refs = await shared;
    const [state] = refs;
    if (state?.accepted_revision != null && state.recent?.length) {
      const [bookmarks, metadata] = await Promise.all([
        Promise.all(state.recent.map(id => rows.get(id))),
        Promise.all(state.recent.map(id => articles.get(id))),
      ]);
      showRecent(assembleLibrary(bookmarks.filter(b => !!b), metadata.filter(m => !!m), ...refs));
    }
  }
  const [bookmarks, metadata, refs] = await Promise.all([rows.getAll(), articles.getAll(), shared]);
  const library = assembleLibrary(bookmarks, metadata, ...refs);
  const state = library.state;
  if (bookmarks.length > 1000 && state?.accepted_revision != null && !state.recent) {
    const recent = bookmarks.slice(0, 40).map(bookmark => bookmark.id);
    void rememberRecent(db, state.accepted_revision, recent).catch(() => {});
  }
  return library;
}

function assembleLibrary(
  bookmarks: Bookmark[], metadata: OfflineArticleMeta[], state: OfflineSyncState | undefined,
  pending: PendingChange[], bodies: string[], versions: string[],
) {
  const apply = localEdits(pending);
  const byBookmark = new Map<string, OfflineArticleMeta>();
  const narrations: ReadyNarrationSummary[] = [];
  for (const meta of metadata) {
    byBookmark.set(meta.bookmark_id, meta);
    if (meta.narration) narrations.push(meta.narration);
  }
  const items: LibraryBookmark[] = [];
  const downloaded = new Set(bodies);
  const updating = new Set<string>();
  const threads = new Set(versions);
  const ids = new Set<string>();
  const copies = new Map<string, string[]>();
  // The first save of a grouped thread is its newest save, regardless of IndexedDB key order.
  bookmarks.sort((a, b) => {
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    return a.id === b.id ? 0 : a.id < b.id ? 1 : -1;
  });
  for (const raw of bookmarks) {
    const bookmark = apply(raw);
    if (!bookmark) continue;
    const meta = byBookmark.get(bookmark.id);
    items.push(withArticleStatus(bookmark, meta));
    const copy = meta?.status === "complete" ? meta.id : xHasCopy(bookmark.x) ? bookmark.x!.version : null;
    if (!copy) continue;
    const saves = copies.get(copy);
    if (saves) saves.push(bookmark.id);
    else copies.set(copy, [bookmark.id]);
    if ((meta?.status === "complete" ? downloaded : threads).has(copy)) ids.add(bookmark.id);
    else if (meta?.previous && downloaded.has(meta.previous.id)) {
      ids.add(bookmark.id);
      updating.add(copy);
    }
  }
  return { items, ids, copies, pending, state, narrations, updating };
}

export type LocalLibrary = ReturnType<typeof assembleLibrary>;

// A failed HTML extraction still has an article ID for conditional deletes.
// Only complete articles are indexed in copies. An X version can be readable instead.
function copyId(item: LibraryBookmark, copies: LocalLibrary["copies"]) {
  if (item.articleId && copies.has(item.articleId)) return item.articleId;
  return xHasCopy(item.x) ? item.x!.version : null;
}

// The durable queue already contains these changes. Apply just the new edits to the open
// list instead of reading every row and article back from IndexedDB on each tap.
export function withQueuedChanges(local: LocalLibrary, added: PendingChange[]): LocalLibrary {
  const pending = [...local.pending, ...added];
  if (added.every(change => change.kind === "save")) return { ...local, pending };
  const apply = localEdits(added);
  const items: LibraryBookmark[] = [];
  let { ids, copies, updating } = local;
  for (const item of local.items) {
    const updated = apply(item);
    if (updated) {
      items.push(updated);
      continue;
    }
    if (ids === local.ids) ids = new Set(ids);
    ids.delete(item.id);
    const id = copyId(item, copies);
    if (id && copies.has(id)) {
      if (copies === local.copies) copies = new Map(copies);
      const saves = copies.get(id)!.filter(key => key !== item.id);
      if (saves.length) copies.set(id, saves);
      else {
        copies.delete(id);
        if (updating.has(id)) {
          if (updating === local.updating) updating = new Set(updating);
          updating.delete(id);
        }
      }
    }
  }
  return { ...local, items, pending, ids, copies, updating };
}

export async function getOfflineBookmarks() {
  return (await getOfflineLibrary()).items;
}

// Keep the bookmark, copy ID and text from one revision during a background sync.
export async function getOfflineArticle(bookmarkId: string): Promise<OfflineArticle | null> {
  const db = await getOfflineDb();
  const tx = db.transaction(["bookmarks", "article_meta", "article_bodies", "outbox"]);
  const [raw, meta, pending] = await Promise.all([
    tx.objectStore("bookmarks").get(bookmarkId),
    tx.objectStore("article_meta").get(bookmarkId),
    tx.objectStore("outbox").getAll(),
  ]);
  const bookmark = raw && localEdits(pending)(raw);
  if (!meta || !bookmark) return null;
  const body = await tx.objectStore("article_bodies").get(meta.id);
  if (!body && meta.previous) {
    const previous = await tx.objectStore("article_bodies").get(meta.previous.id);
    if (previous) return {
      ...meta.previous, bookmark_id: bookmarkId, bookmark: { ...bookmark, share_url: null },
      narration: null, content_html: previous.content_html, updating: meta.id,
    };
  }
  return { ...meta, bookmark, content_html: body?.content_html ?? null };
}

export async function getOfflineSyncState(): Promise<OfflineSyncState | null> {
  return (await (await getOfflineDb()).get("sync_meta", "state")) ?? null;
}

// A stamped first sync is resumable. The cursor and the records advance in one transaction.
export async function appendFirstSync(
  items: ManifestItem[], revision: number, cursor: string | undefined, next: string | null, generation: number,
) {
  const db = await getOfflineDb();
  if (!isPrivateStorageGenerationCurrent(generation)) return false;
  const tx = db.transaction(["bookmarks", "article_meta", "sync_meta"], "readwrite");
  const sync = tx.objectStore("sync_meta");
  const state = await sync.get("state");
  const bookmarks = tx.objectStore("bookmarks");
  if (cursor) {
    if (state?.initial?.cursor !== cursor || state.initial.revision !== revision) return false;
  } else if (state || await bookmarks.count()) return false;

  const writes: Promise<unknown>[] = [tx.done];
  for (const item of items) {
    writes.push(bookmarks.add(item.bookmark));
    if (item.article) writes.push(tx.objectStore("article_meta").add({
      ...item.article, bookmark_id: item.bookmark.id, narration: item.narration,
    }));
  }
  writes.push(sync.put({
    ...state, key: "state", accepted_revision: next ? null : revision,
    initial: next ? { revision, cursor: next } : undefined,
  }));
  await Promise.all(writes);
  return true;
}

export async function replaceOfflineManifest(
  items: ManifestItem[],
  revision: number,
  generation = privateStorageGeneration,
  changes?: { since: number; removed: string[] },
) {
  const db = await getOfflineDb();
  if (!isPrivateStorageGenerationCurrent(generation)) return;
  const tx = db.transaction(["bookmarks", "article_meta", "sync_meta", "x_threads", "article_bodies"], "readwrite");
  const versions = new Set(items.flatMap(({ bookmark }) =>
    xHasCopy(bookmark.x) ? [bookmark.x!.version!] : []));
  const threads = tx.objectStore("x_threads");
  const [threadKeys, bodyKeys, state] = await Promise.all([
    threads.getAllKeys(), tx.objectStore("article_bodies").getAllKeys(), tx.objectStore("sync_meta").get("state"),
  ]);
  // Another tab could have installed a different snapshot while the request was in flight.
  if (changes && (state?.accepted_revision ?? state?.base_revision) !== changes.since) return false;
  const touched = changes && new Set([...changes.removed, ...items.map(item => item.bookmark.id)]);
  const bookmarks = tx.objectStore("bookmarks");
  const articles = tx.objectStore("article_meta");
  const existing = new Set(threadKeys);
  const pending = new Set(state?.refresh_x);
  const bodies = new Set(bodyKeys);
  const wanted = new Set(state?.refresh_articles);
  const older = touched
    ? (await Promise.all([...touched].map(id => articles.get(id)))).filter(meta => !!meta)
    : bodies.size || wanted.size ? await articles.getAll() : [];
  const opened = new Set(older.filter(meta => bodies.has(meta.id) || wanted.has(meta.id)).map(meta => meta.bookmark_id));
  const readable = new Map<string, ArticleMetadata>();
  for (const { previous, bookmark_id, narration, ...article } of older) {
    if (bodies.has(article.id)) readable.set(bookmark_id, article);
    else if (previous && bodies.has(previous.id)) readable.set(bookmark_id, previous);
  }
  const fallback = new Map<string, ArticleMetadata>();
  const replacements = new Set(touched ? wanted : []);
  for (const meta of older) replacements.delete(meta.id);
  const keep = new Set<string>();
  const refresh = new Set<string>();
  const old = existing.size || pending.size ? await bookmarks.getAll() : [];
  for (const bookmark of old) {
    const version = bookmark.x?.version;
    if (version && touched && !touched.has(bookmark.id) && xHasCopy(bookmark.x)) {
      versions.add(version);
      if (pending.has(version) && !existing.has(version)) refresh.add(version);
    }
    if (version && (existing.has(version) || pending.has(version))) keep.add(bookmark.id);
  }
  const requests = new Set(state?.requested);
  const requested = touched ? [...requests].filter(id => !touched.has(id)) : [];
  const referenced = new Set<string>();
  for (const { bookmark, article } of items) {
    if (article) referenced.add(article.id);
    if (requests.has(bookmark.id) &&
        ((article?.status === "complete" && !bodies.has(article.id)) ||
          (xHasCopy(bookmark.x) && !existing.has(bookmark.x!.version!)))) requested.push(bookmark.id);
    if (article?.status === "complete" && opened.has(bookmark.id) && !bodies.has(article.id)) {
      replacements.add(article.id);
      const previous = readable.get(bookmark.id);
      if (previous) {
        fallback.set(bookmark.id, previous);
        referenced.add(previous.id);
      }
    }
    const version = bookmark.x?.version;
    if (version && versions.has(version) && !existing.has(version) && keep.has(bookmark.id))
      refresh.add(version);
  }
  await Promise.all([...existing].filter(version => !versions.has(version)).map(version => threads.delete(version)));
  // Use the same keys and transaction as the replacement, so cleanup never races a new copy.
  const candidates = touched ? older.flatMap(meta => meta.previous ? [meta.id, meta.previous.id] : [meta.id]) : bodyKeys;
  const articlesToRemove = candidates.filter(key => !referenced.has(key));
  for (let i = 0; i < articlesToRemove.length; i += 256) {
    await Promise.all(articlesToRemove.slice(i, i + 256).map(key => tx.objectStore("article_bodies").delete(key)));
  }
  if (touched && changes) {
    await Promise.all([
      ...changes.removed.map(id => bookmarks.delete(id)),
      ...[...touched].map(id => articles.delete(id)),
    ]);
  } else {
    await Promise.all([bookmarks.clear(), articles.clear()]);
  }
  // Queue writes in bounded batches within the same transaction. Waiting for each individual
  // row incurs two browser round trips per save and holds up readers behind the transaction.
  for (let start = 0; start < items.length; start += 256) {
    const writes = [];
    for (const item of items.slice(start, start + 256)) {
      writes.push(bookmarks.put(item.bookmark));
      if (item.article) writes.push(articles.put({
        ...item.article, bookmark_id: item.bookmark.id, narration: item.narration,
        ...(fallback.has(item.bookmark.id) ? { previous: fallback.get(item.bookmark.id) } : {}),
      }));
    }
    await Promise.all(writes);
  }
  await tx.objectStore("sync_meta").put({
    key: "state",
    accepted_revision: revision,
    ...(requested.length ? { requested } : {}),
    ...(refresh.size ? { refresh_x: [...refresh] } : {}),
    ...(replacements.size ? { refresh_articles: [...replacements] } : {}),
  });
  await tx.done;
  return true;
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
    const state = await tx.objectStore("sync_meta").get("state");
    await tx.objectStore("sync_meta").put({ ...state, key: "state", accepted_revision: null, base_revision: undefined });
  }
  await tx.done;
}

export async function putOfflineArticleBody(
  articleId: string,
  contentHtml: string,
  generation = privateStorageGeneration,
) {
  const db = await getOfflineDb();
  if (!isPrivateStorageGenerationCurrent(generation)) return false;
  const tx = db.transaction(["article_meta", "article_bodies"], "readwrite");
  const articles = tx.objectStore("article_meta");
  const current = await articles.index("by-article").get(articleId);
  const writes: Promise<unknown>[] = [tx.done];
  if (current) {
    const bodies = tx.objectStore("article_bodies");
    writes.push(bodies.put({ article_id: articleId, content_html: contentHtml }));
    if (current.previous) {
      const { previous, ...updated } = current;
      writes.push(bodies.delete(previous.id), articles.put(updated));
    }
  }
  await Promise.all(writes);
  return !!current;
}

export async function getOfflineX(bookmarkId: string) {
  const db = await getOfflineDb();
  const tx = db.transaction(["bookmarks", "x_threads"]);
  const entry = await tx.objectStore("bookmarks").get(bookmarkId);
  return entry && xHasCopy(entry.x) ? tx.objectStore("x_threads").get(entry.x!.version!) : undefined;
}

export async function putOfflineX(bookmarkId: string, thread: XThread, generation: number) {
  const db = await getOfflineDb();
  if (!isPrivateStorageGenerationCurrent(generation)) return false;
  const tx = db.transaction(["bookmarks", "x_threads"], "readwrite");
  const bookmark = await tx.objectStore("bookmarks").get(bookmarkId);
  const valid = bookmark?.x?.version === thread.version && xHasCopy(bookmark.x) &&
    thread.posts.some(p => p.id === bookmark.x!.post_id);
  if (valid) await Promise.all([tx.objectStore("x_threads").put(thread), tx.done]);
  else await tx.done;
  return valid;
}

export async function requestOfflineCopy(bookmarkId: string, generation: number) {
  const db = await getOfflineDb();
  if (!isPrivateStorageGenerationCurrent(generation)) throw new Error("Library changed");
  const tx = db.transaction(["bookmarks", "article_meta", "sync_meta"], "readwrite");
  const [bookmark, article, state] = await Promise.all([
    tx.objectStore("bookmarks").get(bookmarkId),
    tx.objectStore("article_meta").get(bookmarkId),
    tx.objectStore("sync_meta").get("state"),
  ]);
  const id = article?.status === "complete" ? article.id : xHasCopy(bookmark?.x) ? bookmark?.x?.version : null;
  if (!id || !state) throw new Error("Copy no longer available");
  const requested = new Set(state.requested);
  if (requested.has(bookmarkId)) return;
  requested.add(bookmarkId);
  const keys = [...requested];
  await Promise.all([tx.objectStore("sync_meta").put({ ...state, requested: keys }), tx.done]);
  return keys;
}

export async function getBodyCoverage(downloadLimit = 0, current?: LocalLibrary) {
  const { items, ids, state, copies, updating } = current ?? await getOfflineLibrary();
  const refresh = new Set([...(state?.refresh_x ?? []), ...(state?.refresh_articles ?? [])]);
  // The library is already in save order. Several posts in a thread share one download.
  const requests = new Set(state?.requested);
  type Copy = { id: string; bookmark_id: string; thread: boolean; updating?: boolean };
  const requested: Copy[] = [], recent: Copy[] = [];
  let total = 0;
  let stored = 0;
  for (const item of items) {
    const id = copyId(item, copies);
    if (!id || copies.get(id)?.[0] !== item.id) continue;
    total++;
    if (ids.has(item.id)) stored++;
    if (downloadLimit && (!ids.has(item.id) || updating.has(id))) {
      const chosen = requests.size && copies.get(id)!.some(key => requests.has(key));
      if (!chosen && total > downloadLimit && !refresh.has(id)) continue;
      const queue = chosen ? requested : recent;
      queue.push({ id, bookmark_id: item.id, thread: id !== item.articleId, ...(updating.has(id) && { updating: true }) });
    }
  }
  return { total, stored, missing: requested.concat(recent) };
}

export async function getOfflineReadableBookmarkIds(): Promise<Set<string>> {
  return (await getOfflineLibrary()).ids;
}

export function invalidatePrivateStorage() {
  privateStorageGeneration += 1;
}

export async function clearOfflineData() {
  invalidatePrivateStorage();
  const db = await getOfflineDb();
  const tx = db.transaction(
    ["bookmarks", "article_meta", "article_bodies", "x_threads", "sync_meta", "offline_audio", "outbox"],
    "readwrite",
  );
  await Promise.all([
    tx.objectStore("bookmarks").clear(),
    tx.objectStore("article_meta").clear(),
    tx.objectStore("article_bodies").clear(),
    tx.objectStore("x_threads").clear(),
    tx.objectStore("sync_meta").clear(),
    tx.objectStore("offline_audio").clear(),
    tx.objectStore("outbox").clear(),
  ]);
  await tx.done;
  if (typeof caches !== "undefined") {
    await caches.delete(audioCacheName());
  }
}

import { ApiError, type UrlKeepClient } from "@url-keep/api-client";
import type { Bookmark, BookmarkSaveResponse } from "@url-keep/shared";
import {
  activeScope, getOfflineDb, isPrivateStorageGenerationCurrent,
  type Change, type PendingChange,
} from "./db";

function check(generation: number) {
  if (!isPrivateStorageGenerationCurrent(generation)) throw new Error("Library changed");
}

// This store is inside the account/instance/epoch database, separate from manifest replacement.
export async function queueChanges(changes: Change[], generation: number) {
  check(generation);
  const db = await getOfflineDb();
  check(generation);
  const tx = db.transaction("outbox", "readwrite");
  const queued = new Date().toISOString();
  // Observe both the requests and the commit. A quota failure can reject either or both.
  const [keys] = await Promise.all([
    Promise.all(changes.map(change => tx.store.add({ ...change, queued }))),
    tx.done,
  ]);
  return changes.map((change, index) => ({ ...change, queued, key: keys[index] }));
}

export async function discardRejected(key: number, generation: number) {
  check(generation);
  const db = await getOfflineDb();
  check(generation);
  const tx = db.transaction("outbox", "readwrite");
  if ((await tx.store.get(key))?.problem) await tx.store.delete(key);
  await tx.done;
}

type Database = Awaited<ReturnType<typeof getOfflineDb>>;

async function send(client: UrlKeepClient, db: Database, change: PendingChange, generation: number) {
  const key = change.key!;
  let renamed: Bookmark | undefined;
  let saved: BookmarkSaveResponse["item"] | undefined;
  // Check against the verified, unedited manifest, never the local overlay.
  if (change.kind === "save") {
    saved = (await client.saveBookmark(change.input)).item;
  } else {
    const [current, meta] = await Promise.all([
      db.get("bookmarks", change.id), db.get("article_meta", change.id),
    ]);
    check(generation);
    if (!current && change.kind === "rename") return "This bookmark is no longer saved.";
    if (current) {
      const applied = change.kind === "rename" && current.title_source === "user" && current.title === change.title;
      if (!applied && ((current.title_source === "user" && current.title !== change.original) ||
          (change.kind === "delete" && (meta?.id ?? null) !== change.articleId)))
        return "Changed on another device. Kept the newer save.";
      if (change.kind === "delete") {
        try {
          await client.deleteBookmark(change.id, { updated: current.updated_at, article: change.articleId });
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 404 && error.code === "not_found")) throw error;
        }
      } else if (!applied) {
        renamed = (await client.updateBookmarkTitle(change.id, { title: change.title }, current.updated_at)).item.bookmark;
      }
    }
  }
  check(generation);
  // If the following sync fails or the tab closes, do not roll back an acknowledged edit.
  const tx = db.transaction(["bookmarks", "article_meta", "article_bodies", "outbox", "sync_meta"], "readwrite");
  const bookmarks = tx.objectStore("bookmarks");
  if (saved) {
    // A duplicate save must not replace a previously downloaded copy or its narration.
    if (!await bookmarks.getKey(saved.bookmark.id)) {
      await bookmarks.put(saved.bookmark);
      if (saved.article) await tx.objectStore("article_meta").put({
        ...saved.article, bookmark_id: saved.bookmark.id, narration: null,
      });
    }
  } else if (change.kind === "delete") {
    await bookmarks.delete(change.id);
    const previous = (await tx.objectStore("article_meta").get(change.id))?.previous;
    if (previous) await tx.objectStore("article_bodies").delete(previous.id);
    await tx.objectStore("article_meta").delete(change.id);
    if (change.articleId) await tx.objectStore("article_bodies").delete(change.articleId);
  } else if (renamed && change.kind === "rename") {
    const current = await bookmarks.get(change.id);
    if (current) await bookmarks.put({
      ...current, title: renamed.title, title_source: "user", updated_at: renamed.updated_at,
    });
  }
  const sync = tx.objectStore("sync_meta");
  const state = await sync.get("state");
  await sync.put({
    ...state, key: "state", accepted_revision: null,
    base_revision: state?.accepted_revision ?? state?.base_revision,
  });
  await tx.objectStore("outbox").delete(key);
  await tx.done;
}

export async function sendWaiting(client: UrlKeepClient, generation: number, changed: () => void) {
  check(generation);
  const scope = activeScope()!;
  const db = await getOfflineDb();
  if (!(await db.count("outbox"))) return false;
  const run = async () => {
    const waiting = (await db.getAll("outbox")).filter(item => !item.problem);
    if (!waiting.length) return false;
    check(generation);
    // The user header protects each write. Also check the server has not been restored/replaced.
    const instance = await client.instance();
    const [, id, epoch] = JSON.parse(scope);
    if (instance.setup_required || instance.id !== id || instance.epoch !== epoch)
      throw new Error("Library changed");
    let refresh = false, modified = false;
    try {
      for (const change of waiting) {
        check(generation);
        let problem: string | undefined;
        try {
          problem = await send(client, db, change, generation);
        } catch (error) {
          // A temporary failure is not a rejection. Preserve order until the next retry.
          if (!(error instanceof ApiError) || error.retryable || error.status < 400 ||
              [401, 408, 429].includes(error.status) || error.status >= 500) throw error;
          if (error.code === "bookmark_changed" || error.code === "not_found") refresh = true;
          problem = error.message;
        }
        check(generation);
        if (problem) await db.put("outbox", { ...change, problem });
        else refresh = true;
        modified = true;
      }
      return refresh;
    } finally {
      if (modified) changed();
    }
  };
  // Two tabs can receive the reconnect event together. Re-read the queue under the lock.
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request("url-keep:outbox:" + scope, run);
  return run();
}

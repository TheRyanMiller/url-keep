import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type UrlKeepClient } from "@url-keep/api-client";
import type { ManifestItem, ManifestResponse } from "@url-keep/shared";
import {
  bindPrivateStorage,
  clearOfflineData,
  closeOfflineDb,
  getBodyCoverage,
  getOfflineDb,
  getOfflineSyncState,
  replaceOfflineManifest,
  storageScope,
  withQueuedChanges,
} from "./db";
import { SyncManager } from "./sync";

function item(title: string, ordinal = 1): ManifestItem {
  const suffix = String(ordinal).padStart(12, "0");
  const bookmarkId = `10000000-0000-4000-8000-${suffix}`;
  const articleId = `20000000-0000-4000-8000-${suffix}`;
  return {
    bookmark: {
      id: bookmarkId,
      url: `https://example.com/article-${ordinal}`,
      normalized_url: `https://example.com/article-${ordinal}`,
      bucket: "reading",
      title,
      title_source: "client",
      image_url: null,
      site_name: "Example",
      saved_via: "web",
      created_at: `2026-01-01T00:00:${String(ordinal % 60).padStart(2, "0")}.000Z`,
      updated_at: "2026-01-01T00:00:00.000Z",
      extraction_status: "complete",
      share_url: null,
    },
    article: {
      id: articleId,
      status: "complete",
      failure_code: null,
      title,
      word_count: 3,
      author: null,
      published_date: null,
      content_source: "server",
      preview: false,
      updated_at: "2026-01-01T00:00:00.000Z",
    },
    narration: null,
  };
}

function client(options: {
  revisions: number[];
  pages: ManifestResponse[];
  body?: (articleId: string) => Promise<string>;
}) {
  const getSyncRevision = vi.fn();
  for (const revision of options.revisions) {
    getSyncRevision.mockResolvedValueOnce({ revision });
  }
  const getManifest = vi.fn();
  for (const page of options.pages) getManifest.mockResolvedValueOnce(page);
  const getArticleBody = vi.fn(options.body ?? (async (id: string) => `<p>${id}</p>`));
  return {
    api: { getSyncRevision, getManifest, getArticleBody } as unknown as UrlKeepClient,
    getSyncRevision,
    getManifest,
    getArticleBody,
  };
}

beforeEach(async () => {
  bindPrivateStorage("test");
  await clearOfflineData();
});

describe("changes made on the phone", () => {
  const instance = { id: "server", epoch: "first", setup_required: false };
  const scope = storageScope("https://example.test", instance, "me");
  const original = item("First");
  const removed = item("Second", 2);
  const added = item("New", 3);
  const save = { kind: "save", input: { url: added.bookmark.url, saved_via: "mobile_web" } } as const;
  const rename = { kind: "rename", id: original.bookmark.id, original: "First", title: "Edited" } as const;
  const deletion = {
    kind: "delete", id: removed.bookmark.id, original: "Second", articleId: removed.article!.id,
  } as const;
  const edited = { ...original, bookmark: { ...original.bookmark, title: "Edited", title_source: "user" as const } };

  function api() {
    const read = client({ revisions: [1, 2], pages: [{ revision: 2, items: [added, edited], next_cursor: null }] });
    return Object.assign(read.api, {
      instance: vi.fn().mockResolvedValue(instance),
      saveBookmark: vi.fn().mockResolvedValue({ item: added, outcome: "queued" }),
      updateBookmarkTitle: vi.fn().mockResolvedValue({ item: edited }),
      deleteBookmark: vi.fn().mockResolvedValue(undefined),
    });
  }

  beforeEach(async () => {
    bindPrivateStorage(scope);
    await clearOfflineData();
    await replaceOfflineManifest([original, removed], 1);
  });

  it("persists all three edits and the reader title across a restart, then sends them once in order", async () => {
    const remote = api();
    const local = new SyncManager(remote);
    await local.hydrateArticle(original.article!.id);
    await local.queue([save, rename, deletion]);
    expect(remote.instance).not.toHaveBeenCalled();
    await closeOfflineDb();
    const reopened = new SyncManager(remote);
    expect((await reopened.getLibrary()).pending.map(c => c.kind)).toEqual(["save", "rename", "delete"]);
    expect((await reopened.getBookmarks()).map(b => b.title)).toEqual(["Edited"]);
    expect((await reopened.getArticle(original.bookmark.id))?.bookmark.title).toBe("Edited");
    expect(await reopened.getArticle(removed.bookmark.id)).toBeNull();
    await Promise.all([reopened.syncOnce(), reopened.syncOnce()]);
    await reopened.waitForHydrationForTests();
    expect(remote.saveBookmark).toHaveBeenCalledExactlyOnceWith(save.input);
    expect(remote.saveBookmark).toHaveBeenCalledBefore(remote.updateBookmarkTitle);
    expect(remote.updateBookmarkTitle).toHaveBeenCalledExactlyOnceWith(
      rename.id, { title: "Edited" }, original.bookmark.updated_at,
    );
    expect(remote.updateBookmarkTitle).toHaveBeenCalledBefore(remote.deleteBookmark);
    expect(remote.deleteBookmark).toHaveBeenCalledExactlyOnceWith(deletion.id, {
      updated: removed.bookmark.updated_at, article: deletion.articleId,
    });
    expect((await reopened.getLibrary()).pending).toEqual([]);
    expect((await reopened.getBookmarks()).map(b => b.title)).toEqual(["New", "Edited"]);
  });

  it("keeps a confirmed save and unsent edits visible if the connection drops halfway through", async () => {
    const remote = api();
    remote.updateBookmarkTitle.mockRejectedValueOnce(new ApiError(0, "lost", "Lost connection"));
    const manager = new SyncManager(remote);
    await manager.queue([save, rename, deletion]);
    await expect(manager.syncOnce()).rejects.toThrow("Lost connection");
    const reopened = new SyncManager(remote);
    expect((await reopened.getLibrary()).pending.map(change => change.kind)).toEqual(["rename", "delete"]);
    expect((await reopened.getBookmarks()).map(row => row.title)).toEqual(["New", "Edited"]);
    expect((await getOfflineSyncState())?.accepted_revision).toBeNull();
    expect(remote.deleteBookmark).not.toHaveBeenCalled();
  });

  it("patches a visible list from the committed queue without re-reading unchanged rows", async () => {
    const remote = api();
    const manager = new SyncManager(remote);
    await manager.hydrateArticle(original.article!.id);
    await manager.hydrateArticle(removed.article!.id);
    const before = await manager.getLibrary();
    await manager.queue([save]);
    expect(manager.peekLibrary()?.items).toBe(before.items);
    await manager.queue([rename, deletion]);
    const current = manager.peekLibrary();
    expect(current?.items.map(item => item.title)).toEqual(["Edited"]);
    expect(current?.ids.has(deletion.id)).toBe(false);
    expect(current?.copies.has(deletion.articleId)).toBe(false);
    expect(before.items).toHaveLength(2);
    expect(current).toEqual(await new SyncManager(remote).getLibrary());
  });

  it("retains a rejection for review, without retrying it or blocking the next save", async () => {
    const remote = api();
    remote.saveBookmark.mockRejectedValueOnce(new ApiError(400, "bad_url", "Link was rejected"));
    const manager = new SyncManager(remote);
    await manager.queue([save, rename]);
    await manager.syncOnce();
    await manager.waitForHydrationForTests();
    const [change] = (await manager.getLibrary()).pending;
    expect(change).toMatchObject({ ...save, problem: "Link was rejected" });
    expect(remote.updateBookmarkTitle).toHaveBeenCalledOnce();
    await manager.dismiss(change.key!);
    expect((await manager.getLibrary()).pending).toEqual([]);
  });

  it("shows the latest library if a different device edits it during replay", async () => {
    const remote = api();
    remote.deleteBookmark.mockRejectedValueOnce(new ApiError(409, "bookmark_changed", "Kept the newer save."));
    const manager = new SyncManager(remote);
    await manager.queue([deletion]);
    await manager.syncOnce();
    await manager.waitForHydrationForTests();
    expect((await manager.getLibrary()).pending).toMatchObject([{ problem: "Kept the newer save." }]);
    expect((await manager.getBookmarks()).map(row => row.title)).toEqual(["New", "Edited"]);
  });

  it("protects a replacement copy and a new title discovered on reconnect", async () => {
    const remote = api();
    const manager = new SyncManager(remote);
    await manager.queue([rename, deletion]);
    await replaceOfflineManifest([
      { ...edited, bookmark: { ...edited.bookmark, title: "Other phone" } },
      { ...removed, article: added.article },
    ], 1);
    await manager.syncOnce();
    await manager.waitForHydrationForTests();
    expect(remote.deleteBookmark).not.toHaveBeenCalled();
    expect(remote.updateBookmarkTitle).not.toHaveBeenCalled();
    expect((await manager.getLibrary()).pending.every(change => change.problem)).toBe(true);
    expect((await manager.getBookmarks()).map(row => row.title)).toEqual(["Second", "Other phone"]);
  });

  it("never sends a queued write to a restored instance or another account", async () => {
    const remote = api();
    remote.instance.mockResolvedValueOnce({ ...instance, epoch: "new" });
    const manager = new SyncManager(remote);
    await manager.queue([save]);
    await expect(manager.syncOnce()).rejects.toThrow("Library changed");
    bindPrivateStorage(storageScope("https://example.test", instance, "other"));
    expect((await new SyncManager(remote).getLibrary()).pending).toEqual([]);
    await expect(manager.queue([rename])).rejects.toThrow("Library changed");
    bindPrivateStorage(scope);
    expect((await new SyncManager(remote).getLibrary()).pending).toHaveLength(1);
    expect(remote.saveBookmark).not.toHaveBeenCalled();
  });

  it("does not write an acknowledgement into a new account", async () => {
    const remote = api();
    remote.saveBookmark.mockImplementationOnce(async () => {
      bindPrivateStorage(storageScope("https://example.test", instance, "new"));
      return { item: added, outcome: "queued" };
    });
    const manager = new SyncManager(remote);
    await manager.queue([save]);
    await expect(manager.syncOnce()).rejects.toThrow("Library changed");
    expect((await new SyncManager(remote).getLibrary()).items).toEqual([]);
  });
});

it("starts a requested download without waiting for a manifest or fetching it twice", async () => {
  const save = item("Read this later");
  const remote = client({ revisions: [], pages: [] });
  await replaceOfflineManifest([save], 1);
  const manager = new SyncManager(remote.api);
  const local = await manager.getLibrary();
  await manager.requestDownload(save.bookmark.id, true);
  await manager.requestDownload(save.bookmark.id, true);
  await manager.waitForHydrationForTests();
  expect(remote.getSyncRevision).not.toHaveBeenCalled();
  expect(remote.getArticleBody).toHaveBeenCalledOnce();
  expect(manager.peekLibrary()?.items).toBe(local.items);
  expect(manager.peekLibrary()?.ids.has(save.bookmark.id)).toBe(true);
});

it("remembers an explicit download beyond the recent 20 and gives it priority on reconnect", async () => {
  const requested = item("Take this on the train");
  const recent = Array.from({ length: 23 }, (_, i) => item("Recent", i + 2));
  const remote = client({ revisions: [2], pages: [] });
  await replaceOfflineManifest([requested, ...recent], 1);
  await new SyncManager(remote.api).requestDownload(requested.bookmark.id);
  await closeOfflineDb();
  expect(remote.getArticleBody).not.toHaveBeenCalled();
  await replaceOfflineManifest([requested, ...recent], 2);
  const manager = new SyncManager(remote.api);
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(remote.getArticleBody).toHaveBeenCalledTimes(21);
  expect(remote.getArticleBody).toHaveBeenNthCalledWith(1, requested.article!.id);
  expect((await manager.getLibrary()).ids.has(requested.bookmark.id)).toBe(true);
});

it("replaces an opened article beyond the recent 20 even if interrupted by a restart", async () => {
  const old = item("Old");
  await replaceOfflineManifest([old], 1);
  const remote = client({ revisions: [2], pages: [] });
  await new SyncManager(remote.api).hydrateArticle(old.article!.id);
  remote.getArticleBody.mockClear();
  const replacement = { ...old, article: item("New edition", 50).article };
  const recent = Array.from({ length: 22 }, (_, i) => item("Recent", i + 2));
  await replaceOfflineManifest([replacement, ...recent], 2);
  await closeOfflineDb();
  const manager = new SyncManager(remote.api);
  expect((await manager.getLibrary()).ids.has(old.bookmark.id)).toBe(true);
  expect(await manager.getArticle(old.bookmark.id)).toMatchObject({
    updating: replacement.article!.id, title: "Old", id: old.article!.id,
    content_html: "<p>" + old.article!.id + "</p>", narration: null,
  });
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(remote.getArticleBody).toHaveBeenCalledTimes(21);
  expect((await manager.getArticle(old.bookmark.id))?.content_html).toContain(replacement.article!.id);
  expect(await (await getOfflineDb()).get("article_bodies", old.article!.id)).toBeUndefined();
});

it("retains only the last downloaded article through multiple updates and drops it on delete", async () => {
  const original = item("Downloaded");
  const remote = client({ revisions: [], pages: [] });
  await replaceOfflineManifest([original], 1);
  await new SyncManager(remote.api).hydrateArticle(original.article!.id);
  for (const revision of [2, 3]) {
    await replaceOfflineManifest([{ ...original, article: item("Edition", revision).article }], revision,
      undefined, { since: revision - 1, removed: [] });
    await closeOfflineDb();
    const local = await new SyncManager(remote.api).getArticle(original.bookmark.id);
    expect(local?.id).toBe(original.article!.id);
    expect(local?.updating).toBe(item("Edition", revision).article!.id);
  }
  await replaceOfflineManifest([], 4, undefined, { since: 3, removed: [original.bookmark.id] });
  expect(await (await getOfflineDb()).count("article_bodies")).toBe(0);
});

describe("SyncManager", () => {
  it("shows and downloads the first page before the second, then resumes after an interruption", async () => {
    const first = item("Newest", 4);
    const remote = client({
      revisions: [6], pages: [{ revision: 6, items: [first], next_cursor: "older" }],
    });
    let drop!: () => void;
    remote.getManifest.mockImplementationOnce(() => new Promise((_, reject) => {
      drop = () => reject(new ApiError(0, "network", "Disconnected"));
    }));
    const manager = new SyncManager(remote.api);
    const work = manager.syncOnce();
    await vi.waitFor(() => expect(remote.getManifest).toHaveBeenCalledTimes(2));
    await manager.waitForHydrationForTests();
    expect((await manager.getArticle(first.bookmark.id))?.content_html).toContain(first.article!.id);
    expect((await manager.getLibrary()).state).toMatchObject({
      accepted_revision: null, initial: { revision: 6, cursor: "older" },
    });
    drop();
    await expect(work).rejects.toThrow("Disconnected");
    await closeOfflineDb();

    const retry = client({ revisions: [6], pages: [{ revision: 6, items: [item("Older")], next_cursor: null }] });
    const reopened = new SyncManager(retry.api);
    await reopened.syncOnce();
    await reopened.waitForHydrationForTests();
    expect(retry.getManifest).toHaveBeenCalledExactlyOnceWith("older", 500);
    expect(retry.getArticleBody).toHaveBeenCalledTimes(1);
    expect((await reopened.getBookmarks()).map(b => b.title)).toEqual(["Newest", "Older"]);
    expect((await getOfflineSyncState())?.accepted_revision).toBe(6);
    expect((await getOfflineSyncState())?.initial).toBeUndefined();
  });

  it("never splices different revisions together or replaces a complete list with an unfinished one", async () => {
    const remote = client({ revisions: [1, 2], pages: [
      { revision: 1, items: [item("Newer")], next_cursor: "next" },
      { revision: 2, items: [item("Gone", 2)], next_cursor: null },
      { revision: 2, items: [item("Correct")], next_cursor: null },
    ] });
    const manager = new SyncManager(remote.api);
    await manager.syncOnce();
    await manager.waitForHydrationForTests();
    expect((await manager.getBookmarks()).map(b => b.title)).toEqual(["Correct"]);

    const next = client({ revisions: [3], pages: [{ revision: 3, items: [item("New")], next_cursor: "more" }] });
    next.getManifest.mockRejectedValueOnce(new Error("Interrupted"));
    const sync = new SyncManager(next.api);
    await expect(sync.syncOnce()).rejects.toThrow("Interrupted");
    expect((await sync.getBookmarks()).map(b => b.title)).toEqual(["Correct"]);
    expect((await getOfflineSyncState())?.accepted_revision).toBe(2);
  });

  it("merges a small update in one request and keeps unrelated bodies, audio and download requests", async () => {
    const untouched = item("Keep", 1);
    const previous = item("Old", 2);
    const removed = item("Removed", 3);
    const chosen = item("Chosen", 4);
    const added = item("New", 5);
    const replacement = { ...item("Updated", 2), article: item("Revised", 6).article };
    const ready = { id: "recording", article_id: untouched.article!.id, sha256: "a".repeat(64), byte_size: 50, duration_ms: 500 };
    await replaceOfflineManifest([{ ...untouched, narration: ready }, previous, removed, chosen], 3);
    const remote = client({ revisions: [], pages: [] });
    const manager = new SyncManager(remote.api);
    for (const row of [untouched, previous, removed]) await manager.hydrateArticle(row.article!.id);
    await manager.requestDownload(chosen.bookmark.id);
    remote.getArticleBody.mockClear();
    remote.getSyncRevision.mockResolvedValueOnce({
      revision: 8, changes: { since: 3, items: [added, replacement], removed: [removed.bookmark.id] },
    });
    await manager.syncOnce();
    await manager.waitForHydrationForTests();
    expect(remote.getSyncRevision).toHaveBeenCalledExactlyOnceWith(3);
    expect(remote.getManifest).not.toHaveBeenCalled();
    expect(remote.getArticleBody).not.toHaveBeenCalledWith(untouched.article!.id);
    expect(remote.getArticleBody).toHaveBeenNthCalledWith(1, chosen.article!.id);
    const local = await manager.getLibrary();
    expect(local.items.map(row => row.title)).toEqual(["New", "Chosen", "Updated", "Keep"]);
    expect(local.narrations).toEqual([ready]);
    expect(local.state?.accepted_revision).toBe(8);
    expect(local.ids.size).toBe(4);
    const db = await getOfflineDb();
    expect(await db.get("article_bodies", previous.article!.id)).toBeUndefined();
    expect(await db.get("article_bodies", removed.article!.id)).toBeUndefined();
    expect((await manager.getArticle(previous.bookmark.id))?.content_html).toContain(replacement.article!.id);
  });

  it("will not apply a late change set over a different revision installed by another tab", async () => {
    await replaceOfflineManifest([item("Before")], 1);
    const remote = client({ revisions: [], pages: [] });
    remote.getSyncRevision.mockImplementationOnce(async () => {
      await replaceOfflineManifest([item("Other tab")], 3);
      return { revision: 2, changes: { since: 1, items: [item("Too late")], removed: [] } };
    }).mockResolvedValueOnce({ revision: 3 });
    const manager = new SyncManager(remote.api);
    await manager.syncOnce();
    await manager.waitForHydrationForTests();
    expect((await manager.getBookmarks())[0].title).toBe("Other tab");
    expect(remote.getSyncRevision).toHaveBeenLastCalledWith(3);
    expect(remote.getManifest).not.toHaveBeenCalled();
  });

  it("falls back to a stable full list on inconsistent changes", async () => {
    await replaceOfflineManifest([item("Before")], 1);
    const remote = client({ revisions: [], pages: [{ revision: 2, items: [item("Verified")], next_cursor: null }] });
    remote.getSyncRevision.mockResolvedValueOnce({
      revision: 2, changes: { since: 1, items: [item("Bad")], removed: [item("Bad").bookmark.id] },
    }).mockResolvedValueOnce({ revision: 2 });
    const manager = new SyncManager(remote.api);
    await manager.syncOnce();
    await manager.waitForHydrationForTests();
    expect(remote.getManifest).toHaveBeenCalledOnce();
    expect((await manager.getBookmarks())[0].title).toBe("Verified");
  });

  it("atomically commits a stable manifest and hydrates bodies separately", async () => {
    const db = await getOfflineDb();
    await db.put("bookmarks", {
      ...item("Stale", 9).bookmark,
      id: "stale",
    });
    const current = item("Current");
    const remote = client({
      revisions: [7],
      pages: [{ revision: 7, items: [current], next_cursor: null }],
    });
    const manager = new SyncManager(remote.api);

    await manager.syncOnce();
    expect((await manager.getBookmarks()).map((bookmark) => bookmark.title)).toEqual(["Current"]);
    expect(await getOfflineSyncState()).toMatchObject({ accepted_revision: 7 });
    await manager.waitForHydrationForTests();
    expect(await manager.getArticle(current.bookmark.id)).toMatchObject({
      bookmark: current.bookmark,
      id: current.article!.id,
      content_html: "<p>" + current.article!.id + "</p>",
    });
    expect(remote.getManifest).toHaveBeenCalledWith(undefined, 100);
  });

  it("keeps the video details the server sends, which decide how a video opens", async () => {
    const talk = item("Talk");
    talk.bookmark.bucket = "videos";
    talk.bookmark.video = { provider: "youtube", id: "AbCdEfGhI01", start: 30 };
    const remote = client({ revisions: [1], pages: [{ revision: 1, items: [talk], next_cursor: null }] });
    const manager = new SyncManager(remote.api);
    await manager.syncOnce();
    expect((await manager.getBookmarks())[0]?.video).toEqual(talk.bookmark.video);
  });

  it("reconciles a late publish response after a different tab has synced a revoke", async () => {
    const story = item("Tides");
    await replaceOfflineManifest([story], 1);
    const page = { revision: 3, items: [story], next_cursor: null };
    const remote = client({ revisions: [3, 3], pages: [page, page] });
    const publisher = new SyncManager(remote.api);
    await new SyncManager(remote.api).syncOnce();
    await publisher.setShareUrl(story.bookmark.id, story.article!.id, "https://example.com/expired");
    expect((await getOfflineSyncState())?.accepted_revision).toBeNull();
    await publisher.syncAfterMutation();
    expect((await publisher.getBookmarks())[0]?.share_url).toBeNull();
    expect((await getOfflineSyncState())?.accepted_revision).toBe(3);
  });

  it("never applies an earlier copy's link to its replacement", async () => {
    const story = item("Revised");
    await replaceOfflineManifest([story], 3);
    const manager = new SyncManager(client({ revisions: [], pages: [] }).api);
    await manager.setShareUrl(story.bookmark.id, "previous-copy", "https://example.com/expired");
    expect((await manager.getBookmarks())[0]?.share_url).toBeNull();
    expect((await getOfflineSyncState())?.accepted_revision).toBe(3);
  });

  it("checks a fresh revision when a save completes during foreground sync", async () => {
    await replaceOfflineManifest([], 1);
    const remote = client({
      revisions: [1, 2],
      pages: [{ revision: 2, items: [item("From iPhone")], next_cursor: null }],
    });
    const manager = new SyncManager(remote.api);
    await Promise.all([manager.syncOnce(), manager.syncAfterMutation()]);
    await manager.waitForHydrationForTests();
    expect((await manager.getBookmarks())[0]?.title).toBe("From iPhone");
  });

  it("rejects repeated article IDs without replacing the previous list", async () => {
    await replaceOfflineManifest([item("Original")], 1);
    const first = item("New");
    const remote = client({
      revisions: [2],
      pages: [{ revision: 2, items: [first, { ...item("Other", 2), article: first.article }], next_cursor: null }],
    });
    const manager = new SyncManager(remote.api);
    await expect(manager.syncOnce()).rejects.toThrow("duplicate article");
    expect((await manager.getBookmarks())[0]?.title).toBe("Original");
  });

  it("discards a late manifest after sign-out", async () => {
    const remote = client({ revisions: [3, 3], pages: [] });
    let release!: () => void;
    remote.getManifest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ revision: 3, items: [item("Private")], next_cursor: null });
        }),
    );
    const manager = new SyncManager(remote.api);
    const sync = manager.syncOnce();
    await vi.waitFor(() => expect(remote.getManifest).toHaveBeenCalled());
    await clearOfflineData();
    release();
    await sync;
    expect(await manager.getBookmarks()).toEqual([]);
    expect(remote.getArticleBody).not.toHaveBeenCalled();
  });

  it("shares in-flight downloads and drops late bodies after sign-out", async () => {
    let release!: (html: string) => void;
    const body = new Promise<string>((resolve) => {
      release = resolve;
    });
    const remote = client({ revisions: [], pages: [], body: () => body });
    const manager = new SyncManager(remote.api);
    const downloads = Promise.all([manager.hydrateArticle("one"), manager.hydrateArticle("one")]);
    await clearOfflineData();
    release("<p>private</p>");
    await downloads;
    expect(remote.getArticleBody).toHaveBeenCalledTimes(1);
    expect(await (await getOfflineDb()).count("article_bodies")).toBe(0);
  });

  it("restarts once when the revision changes during pagination", async () => {
    const remote = client({
      revisions: [1, 2],
      pages: [
        { revision: 2, items: [item("Moving")], next_cursor: null },
        { revision: 2, items: [item("Stable")], next_cursor: null },
      ],
    });
    const manager = new SyncManager(remote.api);
    await manager.syncOnce();
    expect((await manager.getBookmarks())[0]?.title).toBe("Stable");
    expect(remote.getManifest).toHaveBeenCalledTimes(2);
  });

  it("preserves the accepted snapshot after two unstable attempts", async () => {
    await replaceOfflineManifest([item("Existing")], 1);
    const remote = client({
      revisions: [2, 3],
      pages: [
        { revision: 3, items: [item("Unstable one")], next_cursor: null },
        { revision: 4, items: [item("Unstable two")], next_cursor: null },
      ],
    });
    const manager = new SyncManager(remote.api);
    await expect(manager.syncOnce()).rejects.toThrow("snapshot changed");
    expect((await manager.getBookmarks())[0]?.title).toBe("Existing");
    expect((await getOfflineSyncState())?.accepted_revision).toBe(1);
  });

  it("coalesces concurrent foreground triggers", async () => {
    let release!: (value: { revision: number }) => void;
    const firstRevision = new Promise<{ revision: number }>((resolve) => {
      release = resolve;
    });
    const remote = client({
      revisions: [4],
      pages: [{ revision: 4, items: [item("Single flight")], next_cursor: null }],
    });
    remote.getSyncRevision
      .mockReset()
      .mockReturnValueOnce(firstRevision)
      .mockResolvedValueOnce({ revision: 4 });
    const manager = new SyncManager(remote.api);
    const first = manager.syncOnce();
    const second = manager.syncOnce();
    release({ revision: 4 });
    await Promise.all([first, second]);
    expect(remote.getManifest).toHaveBeenCalledTimes(1);
  });

  it("reads the snapshot another tab committed before a revision-equality early exit", async () => {
    await replaceOfflineManifest([item("R2")], 2);
    await replaceOfflineManifest([item("R3")], 3);
    const remote = client({ revisions: [3], pages: [] });
    const manager = new SyncManager(remote.api);

    await manager.syncOnce();

    expect((await manager.getBookmarks())[0]?.title).toBe("R3");
    expect(remote.getManifest).not.toHaveBeenCalled();
  });

  it("shows the saved list after a failed database open even if the server revision is unchanged", async () => {
    await replaceOfflineManifest([item("Still here")], 3);
    await closeOfflineDb();
    const remote = client({ revisions: [3], pages: [] });
    const changed = vi.fn();
    const manager = new SyncManager(remote.api, undefined, false, undefined, false, changed);
    // One rejected IDBOpenDBRequest, without deleting or altering the installed library.
    const open = indexedDB.open.bind(indexedDB);
    const first = vi.spyOn(indexedDB, "open").mockImplementationOnce(name => open(name, 1));
    try {
      await expect(manager.getLibrary()).rejects.toMatchObject({ name: "VersionError" });
    } finally {
      first.mockRestore();
    }
    await manager.syncOnce();
    await manager.waitForHydrationForTests();
    expect(changed).toHaveBeenCalledTimes(1);
    expect((await manager.getBookmarks())[0].title).toBe("Still here");
    expect(remote.getManifest).not.toHaveBeenCalled();
  });

  it("accepts more than fifty bookmarks across bounded manifest pages", async () => {
    const first = Array.from({ length: 100 }, (_, index) => item(`Item ${index}`, index + 1));
    const second = [item("Item 100", 101)];
    const remote = client({
      revisions: [9],
      pages: [
        { revision: 9, items: first, next_cursor: "page-2" },
        { revision: 9, items: second, next_cursor: null },
      ],
    });
    const manager = new SyncManager(remote.api);
    await manager.syncOnce();
    expect(await manager.getBookmarks()).toHaveLength(101);
    expect(remote.getManifest).toHaveBeenNthCalledWith(2, "page-2", 500);
  });
});

it("keeps equal revisions, old bodies and late responses separate across accounts and restores", async () => {
  const first = item("A");
  const a = client({
    revisions: [2],
    pages: [{ revision: 2, items: [first], next_cursor: null }],
    body: async () => "<p>A only</p>",
  });
  const firstManager = new SyncManager(a.api);
  await firstManager.syncOnce();
  await firstManager.waitForHydrationForTests();
  bindPrivateStorage("second");
  const b = client({
    revisions: [2],
    pages: [{ revision: 2, items: [item("B")], next_cursor: null }],
    body: async () => "<p>B only</p>",
  });
  const second = new SyncManager(b.api);
  expect(await second.getBookmarks()).toEqual([]);
  await second.syncOnce();
  await second.waitForHydrationForTests();
  expect(b.getManifest).toHaveBeenCalledTimes(1);
  expect((await second.getArticle(first.bookmark.id))?.content_html).toBe("<p>B only</p>");
  bindPrivateStorage("restored");
  expect(await getOfflineSyncState()).toBeNull();
  bindPrivateStorage("test");
  expect((await new SyncManager(a.api).getArticle(first.bookmark.id))?.content_html).toBe(
    "<p>A only</p>",
  );
});

it("stops the download queue when the network drops and retries on the next sync", async () => {
  const items = Array.from({ length: 8 }, (_, i) => item("Article", i + 1));
  const remote = client({ revisions: [1, 1], pages: [{ revision: 1, items, next_cursor: null }] });
  const error = new ApiError(0, "network_error", "unavailable");
  remote.getArticleBody.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
  const partial = vi.fn();
  const coverage = vi.fn();
  const manager = new SyncManager(remote.api, partial, true, coverage);
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(remote.getArticleBody).toHaveBeenCalledTimes(2);
  expect(partial).toHaveBeenLastCalledWith(true);
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(partial).toHaveBeenLastCalledWith(false);
  expect(coverage).toHaveBeenLastCalledWith({ stored: 8, total: 8 });
});

it("wakes an interrupted reader when its copy arrives, even on an unchanged revision", async () => {
  const story = item("Interrupted");
  const bookmark = story.bookmark.id;
  await replaceOfflineManifest([story], 9);
  const remote = client({ revisions: [9], pages: [] });
  const changed = vi.fn();
  const manager = new SyncManager(remote.api, vi.fn(), false, vi.fn(), false, changed);
  await manager.getLibrary();
  const transfer = () => manager.hydrateArticle(story.article!.id);
  remote.getArticleBody.mockRejectedValueOnce(new ApiError(0, "offline", "Lost connection"));
  await expect(manager.readCopy(bookmark, true, transfer)).rejects.toThrow("will download");
  await expect(manager.readCopy(bookmark, false, transfer)).rejects.toThrow("will download");
  expect(remote.getArticleBody).toHaveBeenCalledOnce();
  expect(changed).not.toHaveBeenCalled();
  expect((await getOfflineSyncState())?.requested).toEqual([bookmark]);
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(changed).toHaveBeenCalledOnce();
  expect((await manager.getArticle(bookmark))?.content_html).toContain(story.article!.id);
});

it("keeps fetched text readable at quota, stops prefetching and later downloads the missing copies", async () => {
  const items = Array.from({ length: 30 }, (_, i) => item("Story", i + 1));
  await replaceOfflineManifest(items, 1);
  const remote = client({ revisions: [1, 1], pages: [] });
  const partial = vi.fn();
  const coverage = vi.fn();
  const manager = new SyncManager(remote.api, partial, true, coverage);
  const put = vi.spyOn(await import("./db"), "putOfflineArticleBody")
    .mockRejectedValue(new DOMException("No room", "QuotaExceededError"));
  try {
    await manager.syncOnce();
    await manager.waitForHydrationForTests();
    expect(remote.getArticleBody).toHaveBeenCalledTimes(2);
    expect(partial).toHaveBeenLastCalledWith(true);
    expect(coverage).toHaveBeenLastCalledWith({ stored: 0, total: 30 });
    const id = items[0].article!.id;
    const live = await manager.readCopy(items[0].bookmark.id, true, () => manager.hydrateArticle(id));
    expect(live).toEqual({ data: "<p>" + id + "</p>", stored: false });
    expect((await manager.getLibrary()).ids.size).toBe(0);
  } finally {
    put.mockRestore();
  }
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(partial).toHaveBeenLastCalledWith(false);
  expect(coverage).toHaveBeenLastCalledWith({ stored: 30, total: 30 });
});

it("pauses a large download during a server outage and resumes only the missing copies", async () => {
  const items = Array.from({ length: 100 }, (_, i) => item("Story", i + 1));
  await replaceOfflineManifest(items, 5);
  const remote = client({ revisions: [5, 5], pages: [] });
  const manager = new SyncManager(remote.api, vi.fn(), true);
  await manager.hydrateArticle(items[0].article!.id);
  remote.getArticleBody.mockClear().mockRejectedValue(new ApiError(503, "down", "Unavailable"));
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(remote.getArticleBody.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(remote.getArticleBody.mock.calls.length).toBeLessThanOrEqual(4);
  expect((await manager.getLibrary()).ids.size).toBe(1);
  remote.getArticleBody.mockClear().mockResolvedValue("<p>Recovered</p>");
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(remote.getArticleBody).toHaveBeenCalledTimes(99);
  expect(remote.getArticleBody).not.toHaveBeenCalledWith(items[0].article!.id);
  expect((await manager.getLibrary()).ids.size).toBe(100);
});

it("counts cached articles without contacting the server or downloading the rest", async () => {
  const remote = client({ revisions: [], pages: [] });
  const items = [item("One"), item("Two", 2)];
  await replaceOfflineManifest(items, 2);
  const coverage = vi.fn();
  const manager = new SyncManager(remote.api, vi.fn(), false, coverage);
  await manager.hydrateArticle(items[0].article!.id);
  await manager.reportCoverage();
  expect(coverage).toHaveBeenLastCalledWith({ stored: 1, total: 2 });
  expect(remote.getSyncRevision).not.toHaveBeenCalled();
  expect(remote.getArticleBody).toHaveBeenCalledTimes(1);
  bindPrivateStorage(null);
  await manager.reportCoverage();
  expect(coverage).toHaveBeenCalledTimes(1);
});

it("opens recent rows with live offline edits without treating them as the entire library", async () => {
  const items = Array.from({ length: 1001 }, (_, i) => item("Story " + i, i + 1));
  await replaceOfflineManifest(items, 3);
  const remote = client({ revisions: [], pages: [] });
  const first = new SyncManager(remote.api);
  const [renamed, removed] = (await first.getLibrary()).items;
  const recent = (await getOfflineSyncState())?.recent;
  expect(recent?.slice(0, 2)).toEqual([renamed.id, removed.id]);
  await first.hydrateArticle(renamed.articleId!);
  await first.queue([
    { kind: "rename", id: renamed.id, original: renamed.title, title: "Edited offline" },
    { kind: "delete", id: removed.id, original: removed.title, articleId: removed.articleId },
  ]);
  await closeOfflineDb();

  const restored = new SyncManager(remote.api);
  const show = vi.fn();
  const full = await restored.getLibrary(page => {
    expect(restored.peekLibrary()).toBeUndefined();
    expect(page.items[0].title).toBe("Edited offline");
    expect(page.ids.has(renamed.id)).toBe(true);
    expect(page.items.some(b => b.id === removed.id)).toBe(false);
    expect(page.pending).toHaveLength(2);
    show(page.items);
  });
  expect(show).toHaveBeenCalledExactlyOnceWith(full.items.slice(0, recent!.length - 1));
  expect(full.items).toHaveLength(1000);
  expect(restored.peekLibrary()).toBe(full);

  // A new revision invalidates the previous order, even when just one row changed.
  await replaceOfflineManifest([item("New arrival", 1200)], 4, undefined, { since: 3, removed: [] });
  const next = new SyncManager(remote.api);
  await next.getLibrary(show);
  expect(show).toHaveBeenCalledOnce();
  expect(remote.getSyncRevision).not.toHaveBeenCalled();
});

it("limits automatic downloads to 20 across refreshes, fetches open articles and supports full coverage", async () => {
  // Leave one older article to open on demand and one for full-library mode.
  const items = Array.from({ length: 22 }, (_, i) => item("Article", 22 - i));
  const pages = [
    { revision: 7, items: items.slice(0, 12), next_cursor: "older" },
    { revision: 7, items: items.slice(12), next_cursor: null },
  ];
  const remote = client({ revisions: [7, 7], pages });
  const manager = new SyncManager(remote.api);
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(remote.getArticleBody).toHaveBeenCalledTimes(20);
  const downloaded = new Set(remote.getArticleBody.mock.calls.map(([id]) => id));
  expect(downloaded).toEqual(new Set(items.slice(0, 20).map(item => item.article!.id)));
  await manager.hydrateArticle(items[20].article!.id);
  expect(remote.getArticleBody).toHaveBeenCalledTimes(21);
  manager.setFullLibrary(true);
  await manager.waitForHydrationForTests();
  expect(remote.getArticleBody).toHaveBeenCalledTimes(items.length);
  expect(remote.getArticleBody).toHaveBeenLastCalledWith(items[21].article!.id);
});

it("counts a downloaded X Article until its queued deletion", async () => {
  const entry = item("X Article");
  const version = "30000000-0000-4000-8000-000000000001";
  entry.article = null;
  entry.bookmark.url = entry.bookmark.normalized_url = "https://x.com/i/article/17";
  entry.bookmark.extraction_status = null;
  entry.bookmark.x = {
    version, post_id: "17", status: "ready", article: true, count: 1, words: 300,
    partial: false, handle: null, name: null, group_id: "40000000-0000-4000-8000-000000000001",
    title: "New Article", expires_at: Date.now() + 86400000,
  };
  await replaceOfflineManifest([entry], 1);
  const remote = client({ revisions: [1], pages: [] });
  const getXThread = vi.fn().mockResolvedValue({ version, posts: [{ id: "17" }] });
  const manager = new SyncManager(Object.assign(remote.api, { getXThread }));
  await manager.requestDownload(entry.bookmark.id, true);
  await manager.waitForHydrationForTests();
  expect(getXThread).toHaveBeenCalledExactlyOnceWith(entry.bookmark.id, version);
  const library = await manager.getLibrary();
  expect(library.items[0].articleId).toBeNull();
  expect(await getBodyCoverage(20, library)).toEqual({ stored: 1, total: 1, missing: [] });
  const removed = withQueuedChanges(library, [{
    kind: "delete", id: entry.bookmark.id, articleId: null,
    original: entry.bookmark.title, queued: new Date().toISOString(),
  }]);
  expect(removed.copies.has(version)).toBe(false);
});

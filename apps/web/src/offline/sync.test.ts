import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type UrlKeepClient } from "@url-keep/api-client";
import type { ManifestItem } from "@url-keep/shared";
import {
  bindPrivateStorage,
  clearOfflineData,
  getOfflineDb,
  getOfflineSyncState,
  replaceOfflineManifest,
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
  pages: Array<{ items: ManifestItem[]; next_cursor: string | null }>;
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

describe("SyncManager", () => {
  it("atomically commits a stable manifest and hydrates bodies separately", async () => {
    const db = await getOfflineDb();
    await db.put("bookmarks", {
      ...item("Stale", 9).bookmark,
      id: "stale",
    });
    const current = item("Current");
    const remote = client({
      revisions: [7, 7],
      pages: [{ items: [current], next_cursor: null }],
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
    const remote = client({ revisions: [1, 1], pages: [{ items: [talk], next_cursor: null }] });
    const manager = new SyncManager(remote.api);
    await manager.syncOnce();
    expect((await manager.getBookmarks())[0]?.video).toEqual(talk.bookmark.video);
  });

  it("reconciles a late publish response after a different tab has synced a revoke", async () => {
    const story = item("Tides");
    await replaceOfflineManifest([story], 1);
    const page = { items: [story], next_cursor: null };
    const remote = client({ revisions: [3, 3, 3, 3], pages: [page, page] });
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
      revisions: [1, 2, 2],
      pages: [{ items: [item("From iPhone")], next_cursor: null }],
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
      pages: [{ items: [first, { ...item("Other", 2), article: first.article }], next_cursor: null }],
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
          release = () => resolve({ items: [item("Private")], next_cursor: null });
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
      revisions: [1, 2, 2, 2],
      pages: [
        { items: [item("Moving")], next_cursor: null },
        { items: [item("Stable")], next_cursor: null },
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
      revisions: [2, 3, 3, 4],
      pages: [
        { items: [item("Unstable one")], next_cursor: null },
        { items: [item("Unstable two")], next_cursor: null },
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
      pages: [{ items: [item("Single flight")], next_cursor: null }],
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

  it("accepts more than fifty bookmarks across bounded manifest pages", async () => {
    const first = Array.from({ length: 100 }, (_, index) => item(`Item ${index}`, index + 1));
    const second = [item("Item 100", 101)];
    const remote = client({
      revisions: [9, 9],
      pages: [
        { items: first, next_cursor: "page-2" },
        { items: second, next_cursor: null },
      ],
    });
    const manager = new SyncManager(remote.api);
    await manager.syncOnce();
    expect(await manager.getBookmarks()).toHaveLength(101);
    expect(remote.getManifest).toHaveBeenNthCalledWith(2, "page-2", 100);
  });
});

it("keeps equal revisions, old bodies and late responses separate across accounts and restores", async () => {
  const first = item("A");
  const a = client({
    revisions: [2, 2],
    pages: [{ items: [first], next_cursor: null }],
    body: async () => "<p>A only</p>",
  });
  const firstManager = new SyncManager(a.api);
  await firstManager.syncOnce();
  await firstManager.waitForHydrationForTests();
  bindPrivateStorage("second");
  const b = client({
    revisions: [2, 2],
    pages: [{ items: [item("B")], next_cursor: null }],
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
  const remote = client({ revisions: [1, 1, 1], pages: [{ items, next_cursor: null }] });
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

it("limits automatic downloads to 20 across refreshes, fetches open articles and supports full coverage", async () => {
  const items = Array.from({ length: 1000 }, (_, i) => item("Article", i + 1));
  const pages = Array.from({ length: 10 }, (_, i) => ({
    items: items.slice(i * 100, i * 100 + 100),
    next_cursor: i < 9 ? String(i + 1) : null,
  }));
  const remote = client({ revisions: [7, 7, 7], pages });
  const manager = new SyncManager(remote.api);
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(remote.getArticleBody).toHaveBeenCalledTimes(20);
  await manager.hydrateArticle(items[999].article!.id);
  expect(remote.getArticleBody).toHaveBeenCalledTimes(21);
  manager.setFullLibrary(true);
  await manager.waitForHydrationForTests();
  expect(remote.getArticleBody).toHaveBeenCalledTimes(1000);
}, 20000);

import { describe, expect, it } from "vitest";
import { testDatabase } from "./test-database";
import { nowIso } from "./utils";
import type { ArticleContentRecord, BookmarkRecord } from "./types";

function bookmark(): BookmarkRecord {
  const now = nowIso();
  return {
    id: "bookmark-1",
    userId: "user-1",
    url: "https://example.com/article",
    normalizedUrl: "https://example.com/article",
    bucket: "reading",
    title: "Article",
    titleSource: "client",
    imageUrl: null,
    siteName: null,
    savedVia: "extension",
    createdAt: now,
    updatedAt: now,
    extractionStatus: null,
  };
}

function article(id: string, source: "client" | "server"): ArticleContentRecord {
  const now = nowIso();
  return {
    id,
    bookmarkId: "bookmark-1",
    userId: "user-1",
    title: "Article",
    contentHtml: `<p>${source} article content</p>`,
    wordCount: 3,
    author: null,
    publishedDate: null,
    extractionStatus: "complete",
    failureCode: null,
    extractedAt: now,
    contentSource: source,
    createdAt: now,
    updatedAt: now,
  };
}

describe("article write precedence", () => {
  it("allows only one server generation to win a compare-and-swap race", () => {
    const store = testDatabase();
    store.insertBookmark(bookmark());
    store.putServerArticleContent(article("pending", "server"), undefined, null);

    const first = store.putServerArticleContent(
      article("generation-a", "server"),
      undefined,
      "pending",
    );
    const stale = store.putServerArticleContent(
      article("generation-b", "server"),
      undefined,
      "pending",
    );

    expect(first.written).toBe(true);
    expect(stale.written).toBe(false);
    expect(store.getArticleContentByBookmarkId("user-1", "bookmark-1")?.id).toBe("generation-a");
  });

  it("never lets a server result overwrite complete client content", () => {
    const store = testDatabase();
    store.insertBookmark(bookmark());
    store.putServerArticleContent(article("pending", "server"), undefined, null);
    store.putClientArticleContent(article("client", "client"), undefined, "pending");

    const stale = store.putServerArticleContent(article("server", "server"), undefined, "pending");

    expect(stale.written).toBe(false);
    expect(store.getArticleContentByBookmarkId("user-1", "bookmark-1")?.contentSource).toBe("client");
  });

  it("advances revisions only for offline-visible material changes", () => {
    const store = testDatabase();
    const item = bookmark();
    store.insertBookmark(item);
    const afterBookmark = store.getSyncRevision(item.userId);

    store.mergeBookmark(item);
    expect(store.getSyncRevision(item.userId)).toBe(afterBookmark);

    const content = article("client", "client");
    store.putClientArticleContent(content, undefined, null);
    const afterArticle = store.getSyncRevision(item.userId);
    expect(afterArticle).toBeGreaterThan(afterBookmark);

    store.putClientArticleContent(content, undefined, null);
    expect(store.getSyncRevision(item.userId)).toBe(afterArticle);

    // A reader link shows in lists. Publishing the live link again changes nothing.
    store.enableBookmarkShare(item.userId, item.id, content.id, "share", nowIso());
    const afterShare = store.getSyncRevision(item.userId);
    expect(afterShare).toBeGreaterThan(afterArticle);
    store.enableBookmarkShare(item.userId, item.id, content.id, "other", nowIso());
    expect(store.getSyncRevision(item.userId)).toBe(afterShare);
  });
});

it("rejects articles attached to a different library even on a direct write", () => {
  const store = testDatabase();
  store.insertBookmark(bookmark());
  store.db.run(
    "INSERT INTO users(id,email,password_hash,created_at) VALUES ('other','other@example.org','unused','now')",
  );
  expect(() =>
    store.putClientArticleContent({ ...article("copy", "client"), userId: "other" }, undefined, null),
  ).toThrow(/FOREIGN KEY/);
  expect(store.getArticleContentByBookmarkId("user-1", "bookmark-1")).toBeNull();
  expect(store.getBookmarkShare("user-1", "bookmark-1")).toBeNull();
});

import { describe, expect, it } from "vitest";
import { findSharePreview, withSharePreview } from "./share-preview";
import { testDatabase } from "./test-database";
import { nowIso } from "./utils";

const shareId = "a".repeat(32);

function sharedStory(imageUrl: string | null = "https://cdn.example.com/lead.jpg") {
  const store = testDatabase();
  const now = nowIso();
  store.insertBookmark({
    id: "bookmark-1",
    userId: "user-1",
    url: "https://www.example.com/story",
    normalizedUrl: "https://www.example.com/story",
    bucket: "reading",
    title: "Story",
    titleSource: "client",
    imageUrl,
    siteName: null,
    savedVia: "web",
    createdAt: now,
    updatedAt: now,
  });
  store.putClientArticleContent(
    {
      id: "article-1",
      bookmarkId: "bookmark-1",
      userId: "user-1",
      title: 'Ferries & "harbors" <tonight>',
      contentHtml: "<p>Body</p>",
      wordCount: 1200,
      author: "Ana Ruiz",
      publishedDate: null,
      extractionStatus: "complete",
      failureCode: null,
      extractedAt: now,
      contentSource: "client",
      createdAt: now,
      updatedAt: now,
    },
    undefined,
    null,
  );
  store.enableBookmarkShare("user-1", "bookmark-1", "article-1", shareId, now);
  const env = (sharing = "true") => ({
    DB: store.db,
    PUBLIC_ORIGIN: "https://keep.example",
    PUBLIC_SHARING: sharing,
    TOKEN_PEPPER: "p".repeat(32),
  });
  return { store, env };
}

describe("reader link previews", () => {
  it("describes a live reader link with its article", () => {
    const { env } = sharedStory();
    expect(findSharePreview(env(), `/s/${shareId}`)).toEqual({
      title: 'Ferries & "harbors" <tonight>',
      description: "Ana Ruiz · example.com · 6 min read",
      imageUrl: "https://cdn.example.com/lead.jpg",
      largeImage: true,
      url: `https://keep.example/s/${shareId}`,
    });
    expect(findSharePreview(env(), "/library")).toBeNull();
    expect(findSharePreview(env(), `/s/${"b".repeat(32)}`)).toBeNull();
    expect(findSharePreview(env("false"), `/s/${shareId}`)).toBeNull();
  });

  it("falls back to the app icon and stops once the link is revoked", () => {
    const { store, env } = sharedStory(null);
    expect(findSharePreview(env(), `/s/${shareId}`)).toMatchObject({
      imageUrl: "https://keep.example/icons/icon-512.png",
      largeImage: false,
    });
    store.disableBookmarkShare("user-1", "bookmark-1", nowIso());
    expect(findSharePreview(env(), `/s/${shareId}`)).toBeNull();
  });

  it("escapes the article into the page head", () => {
    const { env } = sharedStory();
    const html = withSharePreview(
      "<html><head><title>url-keep</title></head><body></body></html>",
      findSharePreview(env(), `/s/${shareId}`)!,
    );
    expect(html).toContain("<title>Ferries &amp; &quot;harbors&quot; &lt;tonight&gt;</title>");
    expect(html).toContain(
      '<meta property="og:title" content="Ferries &amp; &quot;harbors&quot; &lt;tonight&gt;" />',
    );
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html.indexOf("og:image")).toBeLessThan(html.indexOf("</head>"));
    expect(html).not.toContain("<tonight>");
  });
});

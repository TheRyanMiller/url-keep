import { Hono, type Context } from "hono";
import { publishRequestSchema } from "@url-keep/shared";
import type { BookmarkShareRecord, BookmarkRecord, ArticleContentRecord } from "../types";
import { errorResponse, parseJsonBody, type AppEnv } from "../http";
import { makeShareToken, nowIso } from "../utils";
import { configuration } from "../instance";
export const shares = new Hono<AppEnv>();
const RAW_SHARE_ID_PATTERN = /^[a-f0-9]{32}$/;

function parsePublicShareToken(value: string): string | null {
  const trimmed = value.trim();
  return RAW_SHARE_ID_PATTERN.test(trimmed) ? trimmed : null;
}

function bookmarkShareToApi(c: Context<AppEnv>, share: BookmarkShareRecord | null) {
  if (!share) {
    return {
      enabled: false,
      share_url: null,
      created_at: null,
    };
  }

  return {
    enabled: true,
    share_url: `${configuration(c.env).origin}/s/${share.shareId}`,
    created_at: share.enabledAt,
  };
}

function publicShareArticleToApi(bookmark: BookmarkRecord, content: ArticleContentRecord) {
  return {
    article_id: content.id,
    title: content.title,
    url: bookmark.url,
    image_url: bookmark.imageUrl,
    site_name: bookmark.siteName,
    author: content.author,
    published_date: content.publishedDate,
    word_count: content.wordCount,
  };
}

function validateShareableContent(
  content: ArticleContentRecord | null,
  requireBody = true,
): Response | null {
  if (!content || content.extractionStatus !== "complete") {
    return errorResponse(
      "share_unavailable",
      "article extraction must be complete before sharing",
      409,
    );
  }

  if (content.preview) {
    return errorResponse("preview_only", "Only a preview of this article was saved", 409);
  }

  if (requireBody && !content.contentHtml) {
    return errorResponse("share_unavailable", "article content is not available for sharing", 409);
  }

  return null;
}

shares.get("/bookmarks/:id/share", (c) => {
  const { user } = c.get("auth");
  const bookmark = c.get("store").getBookmarkById(user.id, c.req.param("id"));
  if (!bookmark) {
    return errorResponse("not_found", "Bookmark not found", 404);
  }

  const share = c.get("store").getBookmarkShare(user.id, bookmark.id);
  return c.json({ item: bookmarkShareToApi(c, share) });
});

shares.put("/bookmarks/:id/share", async (c) => {
  const { user } = c.get("auth");
  const store = c.get("store");
  const bookmark = store.getBookmarkById(user.id, c.req.param("id"));
  if (!bookmark) {
    return errorResponse("not_found", "Bookmark not found", 404);
  }

  const input = await parseJsonBody(c, publishRequestSchema);
  if (input instanceof Response) return input;
  const content = store.getArticleContentByBookmarkId(user.id, bookmark.id);
  if (content?.id === input.article_id && content.preview)
    return errorResponse("preview_only", "Only a preview of this article was saved", 409);
  const share = store.enableBookmarkShare(
    user.id,
    bookmark.id,
    input.article_id,
    makeShareToken(),
    nowIso(),
  );
  if (!share)
    return errorResponse(
      "article_changed",
      "The saved copy changed. Review the latest article before publishing.",
      409,
    );
  return c.json({ item: bookmarkShareToApi(c, share) });
});

shares.delete("/bookmarks/:id/share", (c) => {
  const { user } = c.get("auth");
  const bookmark = c.get("store").getBookmarkById(user.id, c.req.param("id"));
  if (!bookmark) {
    return errorResponse("not_found", "Bookmark not found", 404);
  }

  c.get("store").disableBookmarkShare(user.id, bookmark.id, nowIso());
  return c.body(null, 204);
});

shares.get("/public/shares/:token", (c) => {
  const shareId = parsePublicShareToken(c.req.param("token"));
  if (!shareId) {
    return errorResponse("not_found", "Share not found", 404);
  }

  const result = c.get("store").getPublicShareById(shareId);
  if (!result || !result.content || validateShareableContent(result.content, false)) {
    return errorResponse("not_found", "Share not found", 404);
  }

  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex, nofollow");
  return c.json({
    item: publicShareArticleToApi(result.bookmark, result.content),
  });
});

shares.get("/public/shares/:token/body", (c) => {
  const shareId = parsePublicShareToken(c.req.param("token"));
  if (!shareId) return errorResponse("not_found", "Share not found", 404);
  const body = c.get("store").getPublicShareBodyById(shareId);
  if (!body) return errorResponse("not_found", "Share not found", 404);
  c.header("Content-Type", "text/html; charset=utf-8");
  c.header("Cache-Control", "no-store");
  c.header("ETag", `"${body.articleId}"`);
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Robots-Tag", "noindex, nofollow");
  return c.body(body.contentHtml);
});

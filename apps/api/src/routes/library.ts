import { saveBookmark } from "../save";
import { Hono, type Context } from "hono";
import { errorResponse, parseJsonBody, readTextBodyWithLimit, type AppEnv } from "../http";
import { configuration, narrationEnabled } from "../instance";
import {
  CAPTURE_REQUEST_MAX_BYTES,
  MANIFEST_MAX_LIMIT,
  classifyBookmarkUrl,
  createBookmarkRequestSchema,
  updateBookmarkTitleRequestSchema,
} from "@url-keep/shared";
import type { BookmarkRecord, ArticleContentRecord } from "../types";
import { InvalidCursorError } from "../store";
import { bookmarkToApi, normalizeUrl, nowIso } from "../utils";
import { runCapturedPageExtraction } from "../extraction";
function parseManifestQuery(c: Context<AppEnv>) {
  const cursor = c.req.query("cursor")?.trim() || undefined;
  const rawLimit = c.req.query("limit");
  const limit = rawLimit ? Number(rawLimit) : MANIFEST_MAX_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MANIFEST_MAX_LIMIT) {
    return errorResponse(
      "invalid_request",
      `limit must be an integer between 1 and ${MANIFEST_MAX_LIMIT}`,
      400,
    );
  }
  return { cursor, limit };
}

function shareOrigin(c: Context<AppEnv>) {
  const { origin, capabilities } = configuration(c.env);
  return capabilities.public_sharing ? origin : null;
}

function bookmarkSaveResponse(
  c: Context<AppEnv>,
  bookmark: BookmarkRecord,
  content: ArticleContentRecord | null,
  status: 200 | 201,
) {
  return c.json(
    {
      item: bookmarkMutationItem(c, bookmark, content),
      outcome:
        content?.extractionStatus === "complete"
          ? "preserved"
          : classifyBookmarkUrl(bookmark.normalizedUrl).autoExtract
            ? "queued"
            : "link_saved",
    },
    status,
  );
}

function articleMetadataToApi(content: ArticleContentRecord | null) {
  return content
    ? {
        id: content.id,
        status: content.extractionStatus,
        failure_code: content.failureCode,
        title: content.title,
        word_count: content.wordCount,
        author: content.author,
        published_date: content.publishedDate,
        content_source: content.contentSource,
        preview: content.preview ?? false,
        updated_at: content.updatedAt,
      }
    : null;
}

function bookmarkMutationItem(
  c: Context<AppEnv>,
  bookmark: BookmarkRecord,
  content: ArticleContentRecord | null,
) {
  return {
    bookmark: {
      ...bookmarkToApi(bookmark, shareOrigin(c)),
      ...(bookmark.bucket === "videos" && c.env.DOWNLOADS?.eligible(bookmark.url)
        ? { downloadable: true } : {}),
    },
    article: articleMetadataToApi(content),
  };
}

export const library = new Hono<AppEnv>();
library.get("/sync/revision", (c) => {
  const revision = c.get("store").getSyncRevision(c.get("auth").user.id);
  c.header("Cache-Control", "no-store");
  return c.json({ revision });
});

library.get("/sync/manifest", (c) => {
  const parsed = parseManifestQuery(c);
  if (parsed instanceof Response) return parsed;
  try {
    const result = c.get("store").listManifest(c.get("auth").user.id, parsed);
    c.header("Cache-Control", "no-store");
    return c.json({
      items: result.items.map((item) => ({
        ...bookmarkMutationItem(c, item.bookmark, item.content),
        narration: narrationEnabled(c.env) ? item.narration : null,
      })),
      next_cursor: result.nextCursor,
    });
  } catch (caught) {
    if (caught instanceof InvalidCursorError) {
      return errorResponse("invalid_cursor", "Manifest cursor is invalid", 400);
    }
    throw caught;
  }
});

library.get("/articles/:articleId/body", (c) => {
  const body = c.get("store").getArticleBodyById(c.get("auth").user.id, c.req.param("articleId"));
  if (!body) return errorResponse("not_found", "Article body not found", 404);
  c.header("Content-Type", "text/html; charset=utf-8");
  c.header("Cache-Control", "private, no-store");
  c.header("ETag", `"${body.articleId}"`);
  c.header("X-Content-Type-Options", "nosniff");
  return c.body(body.contentHtml);
});

library.get("/bookmarks/by-url", (c) => {
  const rawUrl = c.req.query("url");
  if (!rawUrl) {
    return errorResponse("invalid_request", "url is required", 400);
  }

  let normalizedUrl: string;
  try {
    normalizedUrl = normalizeUrl(rawUrl);
  } catch (error) {
    return errorResponse(
      "invalid_request",
      error instanceof Error ? error.message : "Invalid URL",
      400,
    );
  }

  const bookmark = c.get("store").getBookmarkByNormalizedUrl(c.get("auth").user.id, normalizedUrl);

  if (!bookmark) {
    return errorResponse("not_found", "Bookmark not found", 404);
  }

  return c.json({ item: bookmarkToApi(bookmark, shareOrigin(c)) });
});

library.post("/bookmarks", async (c) => {
  const parsed = await parseJsonBody(c, createBookmarkRequestSchema);
  if (parsed instanceof Response) return parsed;

  const { user } = c.get("auth");
  const result = saveBookmark(c.get("store"), user.id, parsed);
  if (result instanceof Response) return result;
  return bookmarkSaveResponse(c, result.bookmark, result.content, result.created ? 201 : 200);
});

library.patch("/bookmarks/:id", async (c) => {
  const parsed = await parseJsonBody(c, updateBookmarkTitleRequestSchema);
  if (parsed instanceof Response) {
    return parsed;
  }

  const bookmark = c.get("store").getBookmarkById(c.get("auth").user.id, c.req.param("id"));

  if (!bookmark) {
    return errorResponse("not_found", "Bookmark not found", 404);
  }

  bookmark.title = parsed.title.trim();
  bookmark.titleSource = "user";
  bookmark.updatedAt = nowIso();
  c.get("store").rename(bookmark.userId, bookmark.id, bookmark.title, bookmark.updatedAt);
  const content = c.get("store").getArticleContentByBookmarkId(c.get("auth").user.id, bookmark.id);
  return c.json({ item: bookmarkMutationItem(c, bookmark, content) });
});

library.put("/bookmarks/:id/capture", async (c) => {
  const { user } = c.get("auth");
  const store = c.get("store");
  if (!store.getBookmarkById(user.id, c.req.param("id")))
    return errorResponse("not_found", "Bookmark not found", 404);
  const contentType = c.req.header("content-type")?.toLowerCase() ?? "";
  if (contentType.split(";")[0].trim() !== "text/html") {
    return errorResponse("unsupported_content_type", "Content-Type must be text/html", 415);
  }
  const html = await readTextBodyWithLimit(c, CAPTURE_REQUEST_MAX_BYTES);
  if (html instanceof Response) return html;
  const bookmark = store.getBookmarkById(user.id, c.req.param("id"));
  if (!bookmark) return errorResponse("not_found", "Bookmark not found", 404);
  if (!classifyBookmarkUrl(bookmark.normalizedUrl).autoExtract) {
    return errorResponse(
      "extraction_unavailable",
      "reader extraction is not available for this bookmark",
      409,
    );
  }
  const result = runCapturedPageExtraction({
    store,
    bookmark,
    documentHtml: html,
    secret: c.env.TOKEN_PEPPER,
    reviewOnly: c.req.query("review") === "1",
    base: c.req.header("X-URL-Keep-Base"),
    approval: c.req.header("X-URL-Keep-Replace"),
  });
  const current = store.getBookmarkById(user.id, bookmark.id);
  if (!current) return errorResponse("not_found", "Bookmark not found", 404);
  const article = store.getArticleContentByBookmarkId(user.id, bookmark.id);
  return c.json({ ...result, item: bookmarkMutationItem(c, current, article) });
});

library.post("/bookmarks/:id/extract", (c) => {
  const { user } = c.get("auth");
  const bookmark = c.get("store").getBookmarkById(user.id, c.req.param("id"));
  if (!bookmark) {
    return errorResponse("not_found", "Bookmark not found", 404);
  }

  if (!classifyBookmarkUrl(bookmark.normalizedUrl).autoExtract) {
    return errorResponse(
      "extraction_unavailable",
      "reader extraction is not available for this bookmark",
      409,
    );
  }

  const force = c.req.query("force")?.toLowerCase() === "true";
  const existing = c.get("store").getArticleContentByBookmarkId(user.id, bookmark.id);

  if (existing?.contentSource === "client" && existing.extractionStatus === "complete") {
    if (force) {
      return errorResponse(
        "client_content_exists",
        "client-captured content exists. delete it first to re-extract from server.",
        409,
      );
    }
    return c.json({ item: bookmarkMutationItem(c, bookmark, existing) });
  }

  if (existing?.extractionStatus === "complete" && !force) {
    return c.json({ item: bookmarkMutationItem(c, bookmark, existing) });
  }

  const store = c.get("store");
  store.ensureJob(bookmark, force);
  const current = store.getBookmarkById(user.id, bookmark.id) ?? bookmark;
  return c.json({ item: bookmarkMutationItem(c, current, existing) }, 202);
});

library.delete("/bookmarks/by-url", async (c) => {
  const rawUrl = c.req.query("url");
  if (!rawUrl) {
    return errorResponse("invalid_request", "url is required", 400);
  }

  let normalizedUrl: string;
  try {
    normalizedUrl = normalizeUrl(rawUrl);
  } catch (error) {
    return errorResponse(
      "invalid_request",
      error instanceof Error ? error.message : "Invalid URL",
      400,
    );
  }

  const user = c.get("auth").user.id;
  const item = c.get("store").deleteBookmarkByNormalizedUrl(user, normalizedUrl);
  if (item) await c.env.DOWNLOADS?.discard(user, item.id);

  return c.body(null, 204);
});

library.delete("/bookmarks/:id", async (c) => {
  if (!c.get("store").deleteBookmark(c.get("auth").user.id, c.req.param("id")))
    return errorResponse("not_found", "Bookmark not found", 404);
  await c.env.DOWNLOADS?.discard(c.get("auth").user.id, c.req.param("id"));
  return c.body(null, 204);
});

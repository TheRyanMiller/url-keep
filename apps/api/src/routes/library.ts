import { xSummary } from "../x/storage";
import { saveBookmark } from "../save";
import { Hono, type Context } from "hono";
import { compress } from "hono/compress";
import { errorResponse, parseJsonBody, readTextBodyWithLimit, type AppEnv } from "../http";
import { configuration, narrationEnabled } from "../instance";
import {
  CAPTURE_REQUEST_MAX_BYTES,
  MANIFEST_BATCH_LIMIT,
  MANIFEST_MAX_LIMIT,
  classifyBookmarkUrl,
  createBookmarkRequestSchema,
  updateBookmarkTitleRequestSchema,
} from "@url-keep/shared";
import type { BookmarkRecord, ArticleContentRecord, ManifestResult } from "../types";
import { InvalidCursorError } from "../store";
import { bookmarkToApi, normalizeUrl } from "../utils";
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
  const batch = cursor && !rawLimit && c.req.query("batch") === "1";
  return { cursor, limit: batch ? MANIFEST_BATCH_LIMIT : limit };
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
      x: xSummary(c.env.DB, bookmark, c.env.X_THREADS === "true"),
    },
    article: articleMetadataToApi(content),
  };
}

function manifestItems(c: Context<AppEnv>, items: ManifestResult["items"]) {
  const audio = narrationEnabled(c.env);
  return items.map(item => ({
    ...bookmarkMutationItem(c, item.bookmark, item.content),
    narration: audio ? item.narration : null,
  }));
}

export const library = new Hono<AppEnv>();
library.get("/sync/revision", compress(), (c) => {
  const store = c.get("store");
  const user = c.get("auth").user.id;
  const revision = store.getSyncRevision(user);
  c.header("Cache-Control", "no-store");
  const raw = c.req.query("since");
  if (raw && /^\d+$/.test(raw)) {
    const since = Number(raw);
    const changes = store.manifestChanges(user, since, revision, MANIFEST_MAX_LIMIT);
    if (changes) {
      const items = manifestItems(c, changes.items);
      if (store.getSyncRevision(user) === revision)
        return c.json({ revision, changes: { since, items, removed: changes.removed } });
    }
  }
  // Most polls return a few ASCII bytes. Let the compression threshold skip these.
  const body = JSON.stringify({ revision });
  return c.body(body, 200, { "Content-Type": "application/json", "Content-Length": String(body.length) });
});

library.get("/sync/manifest", compress(), (c) => {
  const parsed = parseManifestQuery(c);
  if (parsed instanceof Response) return parsed;
  try {
    const store = c.get("store");
    const user = c.get("auth").user.id;
    const revision = store.getSyncRevision(user);
    const result = store.listManifest(user, parsed);
    const items = manifestItems(c, result.items);
    c.header("Cache-Control", "no-store");
    return c.json({
      items,
      next_cursor: result.nextCursor,
      // Clients may keep this page during a first sync only if it belongs to the same revision.
      revision: store.getSyncRevision(user) === revision ? revision : undefined,
    });
  } catch (caught) {
    if (caught instanceof InvalidCursorError) {
      return errorResponse("invalid_cursor", "Manifest cursor is invalid", 400);
    }
    throw caught;
  }
});

library.get("/articles/:articleId/body", compress(), (c) => {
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

  return c.json({ item: bookmarkMutationItem(c, bookmark, null).bookmark });
});

library.post("/bookmarks", async (c) => {
  const parsed = await parseJsonBody(c, createBookmarkRequestSchema);
  if (parsed instanceof Response) return parsed;

  const { user } = c.get("auth");
  const result = saveBookmark(c.get("store"), user.id, parsed, c.env.X_THREADS === "true");
  if (result instanceof Response) return result;
  return bookmarkSaveResponse(c, result.bookmark, result.content, result.created ? 201 : 200);
});

function changedBookmark() {
  return errorResponse("bookmark_changed", "Changed on another device. Kept the newer save.", 409);
}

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
  // Two edits in the same millisecond must still have different versions.
  bookmark.updatedAt = new Date(Math.max(Date.now(), Date.parse(bookmark.updatedAt) + 1 || 0)).toISOString();
  if (!c.get("store").rename(bookmark.userId, bookmark.id, bookmark.title, bookmark.updatedAt,
    c.req.header("X-URL-Keep-Updated"))) return changedBookmark();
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
    fullOnly: c.req.query("full") === "1",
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

library.delete("/bookmarks/:id", (c) => {
  const store = c.get("store");
  const user = c.get("auth").user.id;
  const id = c.req.param("id");
  if (!store.deleteBookmark(user, id, c.req.header("X-URL-Keep-Updated"), c.req.header("X-URL-Keep-Base"))) {
    if (store.getBookmarkById(user, id)) return changedBookmark();
    return errorResponse("not_found", "Bookmark not found", 404);
  }
  return c.body(null, 204);
});

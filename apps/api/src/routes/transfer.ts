import { Hono } from "hono";
import {
  ARTICLE_CONTENT_MAX_BYTES,
  CAPTURE_REQUEST_MAX_BYTES,
  canonicalizeBookmarkUrl,
  classifyBookmarkUrl,
  transferRecordSchema,
  xAddress,
} from "@url-keep/shared";
import { parseJsonBody, errorResponse, type AppEnv } from "../http";
import { normalizePageUrl, normalizeUrl, makeId } from "../utils";
import { sanitizeClientHtml } from "../sanitize";
import { readingText } from "../footnotes";
import { countWords, utf8ByteLength } from "../extraction";
import { streamLibrary } from "../export";
import { xSaveStatement } from "../x/storage";
import { describeInstance } from "../instance";

export const transfer = new Hono<AppEnv>();
transfer.get("/account/export", (c) => {
  const { user, token } = c.get("auth");
  const { format, account, epoch } = c.req.query();
  if (token.kind !== "web" || account !== user.id || epoch !== describeInstance(c.env).epoch)
    return errorResponse("wrong_account", "Refresh your library before exporting", 403);
  if (format !== "ndjson" && format !== "html")
    return errorResponse("invalid_format", "Choose NDJSON or HTML", 400);
  if (c.req.method === "HEAD") return c.body(null);
  const html = format === "html";
  const body = streamLibrary(c.env.DB.connection, user.id, html, c.req.raw.signal);
  if (!body) return errorResponse("busy", "An export is in progress. Try again later.", 429);
  c.header(
    "Content-Disposition",
    html ? 'attachment; filename="bookmarks.html"' : 'attachment; filename="url-keep.ndjson"',
  );
  c.header("Content-Type", html ? "text/html; charset=utf-8" : "application/x-ndjson");
  c.header("X-Accel-Buffering", "no");
  return c.body(body);
});

transfer.post("/account/import", async (c) => {
  const record = await parseJsonBody(c, transferRecordSchema, CAPTURE_REQUEST_MAX_BYTES);
  if (record instanceof Response) return record;
  const userId = c.get("auth").user.id;
  let normalizedUrl: string;
  try {
    // A saved reader copy keeps its own page identity even when the same
    // provider ID also exists in the library as a playable video.
    normalizedUrl = record.article ? normalizePageUrl(record.url) : normalizeUrl(record.url);
  } catch {
    return errorResponse("invalid_url", "Invalid import URL", 400);
  }
  const bucket = record.article ? "reading" : classifyBookmarkUrl(normalizedUrl).bucket;
  const store = c.get("store");
  const bookmark = {
    id: makeId(),
    userId,
    normalizedUrl,
    url: canonicalizeBookmarkUrl(record.url),
    bucket,
    title: record.title,
    titleSource: "user",
    imageUrl: null,
    siteName: null,
    savedVia: "web",
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  } as const;
  if (!record.article && xAddress(record.url) && store.getBookmarkByNormalizedUrl(userId, normalizedUrl))
    return c.json({ created: false });
  const queries = [store.bookmarkStatement(bookmark)];
  const x = !record.article && xSaveStatement(bookmark, false);
  if (x) queries.push(x);
  if (record.watch && bucket === "videos") {
    const { position, duration, watched } = record.watch;
    queries.push([
      `INSERT INTO watch_state(bookmark_id,user_id,position,duration,watched)
       SELECT id,user_id,?,?,? FROM bookmarks WHERE id=? AND user_id=?`,
      position, duration, Number(watched), bookmark.id, userId,
    ]);
  }
  const article = record.article;
  if (article) {
    const html = sanitizeClientHtml(article.html);
    if (!html.trim() || utf8ByteLength(html) > ARTICLE_CONTENT_MAX_BYTES)
      return errorResponse("invalid_article", "Invalid snapshot", 400);
    const words = countWords(readingText(html));
    // The new random bookmark id only exists if the insert above won.
    queries.push([
      `INSERT INTO article_content(id,bookmark_id,user_id,title,content_html,word_count,author,published_date,
      extraction_status,extracted_at,content_source,preview,created_at,updated_at)
      SELECT ?,id,user_id,?,?,?,?,?,'complete',?,'client',?,?,? FROM bookmarks WHERE id=? AND user_id=?`,
      makeId(),
      article.title,
      html,
      words,
      article.author,
      article.published_date,
      article.updated_at,
      Number(article.preview),
      article.updated_at,
      article.updated_at,
      bookmark.id,
      userId,
    ]);
  }
  const [result] = store.db.batch(queries);
  return c.json({ created: result.changes > 0 });
});

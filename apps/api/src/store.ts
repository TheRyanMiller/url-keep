import { xAddress } from "@url-keep/shared";
import { xSaveStatement } from "./x/storage";
import { AccountQueries } from "./account-queries";
import { decodeCursor, encodeCursor } from "./utils";
import type { Database, Statement } from "./database";
import type {
  ArticleBodyRecord,
  ArticleContentWriteResult,
  ArticleContentRecord,
  BookmarkRecord,
  BookmarkShareRecord,
  ManifestListOptions,
  ManifestResult,
  PublicShareLookupRecord,
  PublicArticleBodyRecord,
} from "./types";

export class InvalidCursorError extends Error {}

type BookmarkRow = {
  id: string;
  user_id: string;
  url: string;
  normalized_url: string;
  bucket: BookmarkRecord["bucket"];
  title: string;
  title_source: BookmarkRecord["titleSource"];
  image_url: string | null;
  site_name: string | null;
  saved_via: BookmarkRecord["savedVia"];
  created_at: string;
  updated_at: string;
  extraction_status: BookmarkRecord["extractionStatus"];
  live_share_id?: string | null;
};

type ArticleContentRow = {
  content_id: string | null;
  bookmark_id: string | null;
  content_user_id: string | null;
  content_title: string | null;
  content_html: string | null;
  word_count: number | null;
  author: string | null;
  published_date: string | null;
  content_extraction_status: ArticleContentRecord["extractionStatus"] | null;
  failure_code: ArticleContentRecord["failureCode"];
  extracted_at: string | null;
  content_source: ArticleContentRecord["contentSource"] | null;
  content_preview?: number | null;
  content_created_at: string | null;
  content_updated_at: string | null;
};

type BookmarkShareRow = {
  share_id: string | null;
  share_enabled_at: string | null;
  share_revoked_at: string | null;
};

type BookmarkWithContentRow = BookmarkRow & ArticleContentRow;
type PublicShareRow = BookmarkRow & ArticleContentRow & BookmarkShareRow;
type ReadyNarrationRow = {
  narration_id: string | null;
  narration_article_id: string | null;
  narration_audio_sha256: string | null;
  narration_byte_size: number | null;
  narration_duration_ms: number | null;
};
type OfflineBundleRow = BookmarkWithContentRow & ReadyNarrationRow;

function mapBookmark(row: BookmarkRow | null): BookmarkRecord | null {
  return row
    ? {
        id: row.id,
        userId: row.user_id,
        url: row.url,
        normalizedUrl: row.normalized_url,
        bucket: row.bucket,
        title: row.title,
        titleSource: row.title_source,
        imageUrl: row.image_url,
        siteName: row.site_name,
        savedVia: row.saved_via,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        extractionStatus: row.extraction_status,
        shareId: row.live_share_id ?? null,
      }
    : null;
}

function mapArticleContent(row: ArticleContentRow | null): ArticleContentRecord | null {
  return row?.content_id && row.bookmark_id && row.content_user_id && row.content_title !== null
    ? {
        id: row.content_id,
        bookmarkId: row.bookmark_id,
        userId: row.content_user_id,
        title: row.content_title,
        contentHtml: row.content_html,
        wordCount: row.word_count ?? 0,
        author: row.author,
        publishedDate: row.published_date,
        extractionStatus: row.content_extraction_status ?? "pending",
        failureCode: row.failure_code,
        extractedAt: row.extracted_at,
        contentSource: row.content_source ?? null,
        preview: !!row.content_preview,
        createdAt: row.content_created_at ?? row.extracted_at ?? row.content_updated_at ?? "",
        updatedAt: row.content_updated_at ?? row.extracted_at ?? row.content_created_at ?? "",
      }
    : null;
}

function mapBookmarkShare(
  row: BookmarkShareRow | null,
  bookmark: Pick<BookmarkRecord, "id" | "userId">,
): BookmarkShareRecord | null {
  return row?.share_id && row.share_enabled_at && !row.share_revoked_at
    ? {
        bookmarkId: bookmark.id,
        userId: bookmark.userId,
        shareId: row.share_id,
        enabledAt: row.share_enabled_at,
        revokedAt: row.share_revoked_at,
      }
    : null;
}

// A queued retry can coexist with the last failed attempt or a readable copy.
const extractionStatusSql = `CASE
  WHEN ac.extraction_status='complete' THEN 'complete'
  WHEN EXISTS(SELECT 1 FROM extraction_jobs WHERE bookmark_id=b.id) THEN 'pending'
  ELSE ac.extraction_status END AS extraction_status`;

const liveShareSql = `CASE WHEN b.share_enabled_at IS NOT NULL AND b.share_revoked_at IS NULL
  THEN b.share_id END AS live_share_id`;

function bookmarkSelectSql() {
  return `
    SELECT
      b.id,
      b.user_id,
      b.url,
      b.normalized_url,
      b.bucket,
      b.title,
      b.title_source,
      coalesce(v.thumbnail, b.image_url) AS image_url,
      coalesce(v.channel, b.site_name) AS site_name,
      b.saved_via,
      b.created_at,
      b.updated_at,
      ${extractionStatusSql},
      ${liveShareSql}
    FROM bookmarks b
    LEFT JOIN video_metadata v ON v.bookmark_id = b.id
    LEFT JOIN article_content ac ON ac.bookmark_id = b.id
  `;
}

function bookmarkShareSelectSql(alias?: string) {
  const prefix = alias ? `${alias}.` : "";
  return `
    ${prefix}share_id,
    ${prefix}share_enabled_at,
    ${prefix}share_revoked_at
  `;
}

function articleContentSelectSql() {
  return `
    ac.id AS content_id,
    ac.bookmark_id,
    ac.user_id AS content_user_id,
    ac.title AS content_title,
    ac.content_html,
    ac.word_count,
    ac.author,
    ac.published_date,
    ac.extraction_status AS content_extraction_status,
    ac.failure_code,
    ac.extracted_at,
    ac.content_source,
    ac.preview AS content_preview,
    ac.created_at AS content_created_at,
    ac.updated_at AS content_updated_at
  `;
}

function articleMetadataSelectSql() {
  return `
    ac.id AS content_id,
    ac.bookmark_id,
    ac.user_id AS content_user_id,
    ac.title AS content_title,
    NULL AS content_html,
    ac.word_count,
    ac.author,
    ac.published_date,
    ac.extraction_status AS content_extraction_status,
    ac.failure_code,
    ac.extracted_at,
    ac.content_source,
    ac.preview AS content_preview,
    ac.created_at AS content_created_at,
    ac.updated_at AS content_updated_at
  `;
}

export class Store {
  readonly accounts: AccountQueries;
  constructor(readonly db: Database) {
    this.accounts = new AccountQueries(db);
  }

  getSyncRevision(userId: string): number {
    const row = this.db.get<{ revision: number }>(
      "SELECT revision FROM offline_sync_state WHERE user_id = ? LIMIT 1",
      userId,
    );
    return row?.revision ?? 0;
  }

  getBookmarkByNormalizedUrl(userId: string, normalizedUrl: string): BookmarkRecord | null {
    const lookup = (url: string) => this.db.get<BookmarkRow>(
      `${bookmarkSelectSql()} WHERE b.user_id = ? AND b.normalized_url = ? LIMIT 1`,
      userId,
      url,
    );
    const row = lookup(normalizedUrl);
    if (row) return mapBookmark(row);
    const address = xAddress(normalizedUrl);
    if (address) {
      const legacy = this.db.get<{ bookmark_id: string }>(
        "SELECT bookmark_id FROM x_saves WHERE user_id=? AND post_id=? ORDER BY rowid LIMIT 1",
        userId, address.id,
      );
      return legacy ? this.getBookmarkById(userId, legacy.bookmark_id) : null;
    }
    // An existing phone share can be upgraded from a browser and vice versa.
    // Keep the saved address and prefer an exact match if both already exist.
    const story = /^(https:\/\/(?:www\.)?nytimes\.com\/\d{4}\/\d{2}\/\d{2}\/[^?#]+\.html)(\?smid=nytcore-ios-share)?$/.exec(normalizedUrl);
    if (!story) return null;
    return mapBookmark(lookup(story[2] ? story[1] : story[1] + "?smid=nytcore-ios-share"));
  }

  getBookmarkById(userId: string, id: string): BookmarkRecord | null {
    const row = this.db.get<BookmarkRow>(
      `${bookmarkSelectSql()} WHERE b.user_id = ? AND b.id = ? LIMIT 1`,
      userId,
      id,
    );
    return mapBookmark(row);
  }

  // Missing revisions can represent a group-wide change or a library predating the log.
  // In either case the caller falls back to a complete snapshot.
  manifestChanges(userId: string, since: number, revision: number, limit: number) {
    if (since < 0 || since >= revision || revision - since > 512) return;
    const rows = this.db.all<{ bookmark_id: string }>(
      "SELECT bookmark_id FROM offline_changes WHERE user_id=? AND revision>? AND revision<=?",
      userId, since, revision,
    );
    if (rows.length !== revision - since) return;
    const ids = new Set(rows.map(row => row.bookmark_id));
    if (ids.size > limit) return;
    const { items } = this.listManifest(userId, { limit }, [...ids]);
    for (const item of items) ids.delete(item.bookmark.id);
    return { items, removed: [...ids] };
  }

  listManifest(userId: string, options: ManifestListOptions, only?: string[]): ManifestResult {
    const cursor = decodeCursor(options.cursor);
    if (options.cursor && !cursor) throw new InvalidCursorError();
    const clauses = ["b.user_id = ?"];
    const bindings: Array<string | number> = [userId];
    if (only) {
      clauses.push("b.id IN (" + only.map(() => "?").join(",") + ")");
      bindings.push(...only);
    }
    if (cursor) {
      // Seek directly into idx_bookmarks_user_created, including when many saves share a time.
      clauses.push("(b.created_at, b.id) < (?, ?)");
      bindings.push(cursor.createdAt, cursor.id);
    }
    bindings.push(options.limit + 1);

    const rows = this.db.all<OfflineBundleRow>(
      `
        SELECT
          b.id,
          b.user_id,
          b.url,
          b.normalized_url,
          b.bucket,
          b.title,
          b.title_source,
          coalesce(v.thumbnail, b.image_url) AS image_url,
          coalesce(v.channel, b.site_name) AS site_name,
          b.saved_via,
          b.created_at,
          b.updated_at,
          ${extractionStatusSql},
          ${liveShareSql},
          ${articleMetadataSelectSql()},
          n.id AS narration_id,
          n.article_id AS narration_article_id,
          n.audio_sha256 AS narration_audio_sha256,
          n.byte_size AS narration_byte_size,
          n.duration_ms AS narration_duration_ms
        FROM bookmarks b
        LEFT JOIN video_metadata v ON v.bookmark_id = b.id
        LEFT JOIN article_content ac ON ac.bookmark_id = b.id AND ac.user_id = b.user_id
        LEFT JOIN narrations n ON n.article_id = ac.id AND n.status = 'ready' AND n.stale = 0
        WHERE ${clauses.join(" AND ")}
        ORDER BY b.created_at DESC, b.id DESC
        LIMIT ?
      `,
      ...bindings,
    );
    const hasMore = rows.length > options.limit;
    const page = hasMore ? rows.slice(0, options.limit) : rows;
    const items = page.map((row) => ({
      bookmark: mapBookmark(row)!,
      content: mapArticleContent(row),
      narration:
        row.narration_id &&
        row.narration_article_id &&
        row.narration_audio_sha256 &&
        row.narration_byte_size &&
        row.narration_duration_ms
          ? {
              id: row.narration_id,
              article_id: row.narration_article_id,
              sha256: row.narration_audio_sha256,
              byte_size: row.narration_byte_size,
              duration_ms: row.narration_duration_ms,
            }
          : null,
    }));
    return {
      items,
      nextCursor: hasMore ? encodeCursor(items[items.length - 1].bookmark) : null,
    };
  }

  bookmarkStatement(bookmark: BookmarkRecord): Statement {
    return [
      "INSERT INTO bookmarks (id, user_id, url, normalized_url, bucket, title, title_source, image_url, site_name, saved_via, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, normalized_url) DO NOTHING",
      bookmark.id,
      bookmark.userId,
      bookmark.url,
      bookmark.normalizedUrl,
      bookmark.bucket,
      bookmark.title,
      bookmark.titleSource,
      bookmark.imageUrl,
      bookmark.siteName,
      bookmark.savedVia,
      bookmark.createdAt,
      bookmark.updatedAt,
    ];
  }

  private jobStatement(bookmark: BookmarkRecord, force = false): Statement {
    const grace = !force && ["extension", "ios_share"].includes(bookmark.savedVia) ? 20000 : 0;
    return [
      `INSERT OR IGNORE INTO extraction_jobs(bookmark_id,next_at,force)
      SELECT id,?,? FROM bookmarks WHERE id=? AND user_id=? AND NOT EXISTS(
        SELECT 1 FROM article_content WHERE bookmark_id=bookmarks.id AND extraction_status='complete'
          AND (?=0 OR content_source='client')
      )`,
      Date.now() + grace,
      Number(force),
      bookmark.id,
      bookmark.userId,
      Number(force),
    ];
  }
  ensureJob(bookmark: BookmarkRecord, force = false) {
    this.db.run(...this.jobStatement(bookmark, force));
  }
  insertBookmark(bookmark: BookmarkRecord, enqueue = false, enableX = false) {
    const statements = [this.bookmarkStatement(bookmark)];
    const x = xSaveStatement(bookmark, enableX);
    if (x) statements.push(x);
    else if (enqueue) statements.push(this.jobStatement(bookmark));
    const [result] = this.db.batch(statements);
    return result.changes > 0;
  }

  rename(userId: string, id: string, title: string, now: string, updated?: string) {
    return this.db.run(
      `UPDATE bookmarks SET title = ?, title_source = 'user', updated_at = ?
       WHERE id = ? AND user_id = ? AND (? IS NULL OR updated_at = ?)`,
      title, now, id, userId, updated ?? null, updated ?? null,
    ).changes > 0;
  }

  mergeBookmark(bookmark: BookmarkRecord): void {
    this.db.run(
      `UPDATE bookmarks SET bucket = ?,
          title = CASE WHEN title_source = 'fallback' THEN ? ELSE title END,
          title_source = CASE WHEN title_source = 'fallback' THEN ? ELSE title_source END,
          image_url = coalesce(image_url, ?), site_name = coalesce(site_name, ?), updated_at = ?
         WHERE id = ? AND user_id = ?
           AND (bucket != ? OR (title_source = 'fallback' AND ? != 'fallback')
             OR (image_url IS NULL AND ? IS NOT NULL) OR (site_name IS NULL AND ? IS NOT NULL))`,
      bookmark.bucket,
      bookmark.title,
      bookmark.titleSource,
      bookmark.imageUrl,
      bookmark.siteName,
      bookmark.updatedAt,
      bookmark.id,
      bookmark.userId,
      bookmark.bucket,
      bookmark.titleSource,
      bookmark.imageUrl,
      bookmark.siteName,
    );
  }

  getBookmarkShare(userId: string, bookmarkId: string): BookmarkShareRecord | null {
    const row = this.db.get<Pick<BookmarkRow, "id" | "user_id"> & BookmarkShareRow>(
      `
          SELECT
            id,
            user_id,
            ${bookmarkShareSelectSql()}
          FROM bookmarks
          WHERE user_id = ? AND id = ?
          LIMIT 1
        `,
      userId,
      bookmarkId,
    );

    if (!row) {
      return null;
    }

    return mapBookmarkShare(row, {
      id: row.id,
      userId: row.user_id,
    });
  }

  enableBookmarkShare(
    userId: string,
    bookmarkId: string,
    articleId: string,
    shareId: string,
    enabledAt: string,
  ): BookmarkShareRecord | null {
    const result = this.db.run(
      `
      UPDATE bookmarks SET share_id = coalesce(share_id, ?),
        share_enabled_at = coalesce(share_enabled_at, ?), share_revoked_at = NULL
      WHERE id = ? AND user_id = ? AND EXISTS (
        SELECT 1 FROM article_content WHERE bookmark_id = bookmarks.id
          AND user_id = bookmarks.user_id AND id = ?
          AND extraction_status = 'complete' AND length(content_html) > 0
      )`,
      shareId,
      enabledAt,
      bookmarkId,
      userId,
      articleId,
    );
    return result.changes ? this.getBookmarkShare(userId, bookmarkId) : null;
  }

  disableBookmarkShare(userId: string, bookmarkId: string, revokedAt: string): void {
    this.db.run(
      `
          UPDATE bookmarks
          SET
            share_id = NULL,
            share_enabled_at = NULL,
            share_revoked_at = ?
          WHERE user_id = ? AND id = ?
        `,
      revokedAt,
      userId,
      bookmarkId,
    );
  }

  getPublicShareById(shareId: string): PublicShareLookupRecord | null {
    const row = this.db.get<PublicShareRow>(
      `
          SELECT
            b.id,
            b.user_id,
            b.bucket,
            b.url,
            b.normalized_url,
            b.title,
            b.title_source,
            b.image_url,
            b.site_name,
            b.saved_via,
            b.created_at,
            b.updated_at,
            ac.extraction_status AS extraction_status,
            ${bookmarkShareSelectSql("b")},
            ${articleMetadataSelectSql()}
          FROM bookmarks b
          LEFT JOIN article_content ac ON ac.bookmark_id = b.id
          WHERE b.share_id = ? AND b.share_enabled_at IS NOT NULL AND b.share_revoked_at IS NULL
          LIMIT 1
        `,
      shareId,
    );

    if (!row) {
      return null;
    }

    const bookmark = mapBookmark(row);
    if (!bookmark) {
      return null;
    }

    const share = mapBookmarkShare(row, bookmark);
    if (!share) {
      return null;
    }

    return {
      bookmark,
      content: mapArticleContent(row),
      share,
    };
  }

  getArticleContentByBookmarkId(userId: string, bookmarkId: string): ArticleContentRecord | null {
    const row = this.db.get<ArticleContentRow>(
      `
          SELECT ${articleContentSelectSql()}
          FROM article_content ac
          WHERE ac.user_id = ? AND ac.bookmark_id = ?
          LIMIT 1
        `,
      userId,
      bookmarkId,
    );
    return mapArticleContent(row);
  }

  getArticleBodyById(userId: string, articleId: string): ArticleBodyRecord | null {
    const row = this.db.get<{ id: string; content_html: string }>(
      `
        SELECT id, content_html
        FROM article_content
        WHERE id = ? AND user_id = ? AND extraction_status = 'complete'
          AND content_html IS NOT NULL
        LIMIT 1
      `,
      articleId,
      userId,
    );
    return row ? { articleId: row.id, contentHtml: row.content_html } : null;
  }

  getPublicShareBodyById(shareId: string): PublicArticleBodyRecord | null {
    const row = this.db.get<{ id: string; content_html: string }>(
      `
        SELECT ac.id, ac.content_html
        FROM bookmarks b
        JOIN article_content ac ON ac.bookmark_id = b.id AND ac.user_id = b.user_id
        WHERE b.share_id = ? AND b.share_enabled_at IS NOT NULL
          AND b.share_revoked_at IS NULL
          AND ac.extraction_status = 'complete'
          AND ac.content_html IS NOT NULL
        LIMIT 1
      `,
      shareId,
    );
    return row ? { articleId: row.id, contentHtml: row.content_html } : null;
  }

  private articleInsertStatement(
    content: ArticleContentRecord,
    condition: "after_delete" | "if_absent",
  ): Statement {
    const where =
      condition === "after_delete"
        ? "WHERE changes() = 1"
        : "WHERE NOT EXISTS (SELECT 1 FROM article_content WHERE bookmark_id = ? AND user_id = ?)";

    return [
      `
          INSERT INTO article_content (
            id,
            bookmark_id,
            user_id,
            title,
            content_html,
            word_count,
            author,
            published_date,
            extraction_status,
            failure_code,
            extracted_at,
            content_source,
            preview,
            created_at,
            updated_at
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          ${where}
        `,
      content.id,
      content.bookmarkId,
      content.userId,
      content.title,
      content.contentHtml,
      content.wordCount,
      content.author,
      content.publishedDate,
      content.extractionStatus,
      content.failureCode,
      content.extractedAt,
      content.contentSource,
      Number(content.preview ?? false),
      content.createdAt,
      content.updatedAt,
      ...(condition === "if_absent" ? [content.bookmarkId, content.userId] : []),
    ];
  }

  private bookmarkUpdateStatement(bookmark: BookmarkRecord, expectedArticleId: string): Statement {
    return [
      `
          UPDATE bookmarks
          SET
            title = CASE WHEN title_source = 'user' THEN title ELSE ? END,
            title_source = CASE WHEN title_source = 'user' THEN title_source ELSE ? END,
            image_url = coalesce(?, image_url),
            site_name = coalesce(site_name, ?),
            updated_at = ?
          WHERE id = ? AND user_id = ?
          AND EXISTS (
            SELECT 1
            FROM article_content
            WHERE bookmark_id = ? AND user_id = ? AND id = ?
          )
        `,
      bookmark.title,
      bookmark.titleSource,
      bookmark.imageUrl,
      bookmark.siteName,
      bookmark.updatedAt,
      bookmark.id,
      bookmark.userId,
      bookmark.id,
      bookmark.userId,
      expectedArticleId,
    ];
  }

  private putArticleContent(
    content: ArticleContentRecord,
    bookmark: BookmarkRecord | undefined,
    protectCompleteClientContent: boolean,
    expectedArticleId: string | null,
  ): ArticleContentWriteResult {
    const statements: Statement[] = [];
    if (expectedArticleId === null) {
      statements.push(this.articleInsertStatement(content, "if_absent"));
    } else {
      statements.push(
        [
          `
              DELETE FROM article_content
              WHERE user_id = ? AND bookmark_id = ? AND id = ?
                AND (? = 0 OR NOT (content_source = 'client' AND extraction_status = 'complete'))
            `,
          content.userId,
          content.bookmarkId,
          expectedArticleId,
          Number(protectCompleteClientContent),
        ],
        this.articleInsertStatement(content, "after_delete"),
      );
    }

    const insertIndex = statements.length - 1;
    if (bookmark) {
      statements.push(this.bookmarkUpdateStatement(bookmark, content.id));
    }

    const results = this.db.batch(statements);
    const written = (results[insertIndex]?.changes ?? 0) > 0;
    return { written };
  }

  putClientArticleContent(
    content: ArticleContentRecord,
    bookmark: BookmarkRecord | undefined,
    expectedArticleId: string | null,
  ): ArticleContentWriteResult {
    return this.putArticleContent(content, bookmark, false, expectedArticleId);
  }

  putServerArticleContent(
    content: ArticleContentRecord,
    bookmark: BookmarkRecord | undefined,
    expectedArticleId: string | null,
  ): ArticleContentWriteResult {
    return this.putArticleContent(content, bookmark, true, expectedArticleId);
  }

  recordServerArticleFailure(
    content: ArticleContentRecord,
    expectedArticleId: string | null,
  ): ArticleContentWriteResult {
    return this.putArticleContent(content, undefined, true, expectedArticleId);
  }

  deleteBookmark(userId: string, id: string, updated?: string, base?: string): boolean {
    // Test both versions in the write itself. A capture can replace an article without a rename.
    return this.db.run(
      `DELETE FROM bookmarks WHERE user_id = ? AND id = ? AND (? IS NULL OR updated_at = ?)
       AND (? IS NULL OR COALESCE((SELECT id FROM article_content
         WHERE bookmark_id = bookmarks.id AND user_id = bookmarks.user_id), 'none') = ?)`,
      userId, id, updated ?? null, updated ?? null, base ?? null, base ?? null,
    ).changes > 0;
  }
}

import { xAddress, xTitle, type XSummary } from "@url-keep/shared";
import type { Database, Statement } from "../database";
import type { BookmarkRecord } from "../types";

export function xSaveStatement(bookmark: BookmarkRecord, enabled: boolean): Statement | null {
  const address = xAddress(bookmark.url);
  if (!address) return null;
  return [
    `INSERT INTO x_saves(bookmark_id,user_id,post_id,article_ref,state,next_at)
     SELECT b.id,b.user_id,coalesce((SELECT post_id FROM x_members WHERE user_id=b.user_id
       AND article_id=? AND quoted=0 LIMIT 1),?),?,CASE WHEN ? AND u.x_enabled THEN 'loading' ELSE 'link' END,
       CASE WHEN ? AND u.x_enabled THEN 0 ELSE NULL END
     FROM bookmarks b JOIN users u ON b.user_id=u.id WHERE b.id=? AND b.user_id=?`,
    address.article ? address.id : null,
    address.id,
    address.article ? address.id : null,
    Number(enabled),
    Number(enabled),
    bookmark.id,
    bookmark.userId,
  ];
}

export function queueX(db: Database, user: string, bookmark: string) {
  return db.run(
    `UPDATE x_saves SET state='loading',next_at=0,attempts=0,lease=NULL
     WHERE user_id=? AND bookmark_id=? AND next_at IS NULL
     AND EXISTS(SELECT 1 FROM users WHERE id=? AND x_enabled=1)`,
    user,
    bookmark,
    user,
  );
}

export function preferences(db: Database, user: string) {
  return !!db.get<{ x_enabled: number }>("SELECT x_enabled FROM users WHERE id=?", user)?.x_enabled;
}

export function setPreference(db: Database, user: string, enabled: boolean, bookmark?: string) {
  db.transaction(() => {
    db.run("UPDATE users SET x_enabled=? WHERE id=?", Number(enabled), user);
    if (!enabled) {
      db.run("DELETE FROM x_threads WHERE user_id=?", user);
      db.run("UPDATE x_saves SET state='link',lease=NULL,next_at=NULL,attempts=0 WHERE user_id=?", user);
    } else if (bookmark) queueX(db, user, bookmark);
  });
}

type SummaryRow = {
  post_id: string;
  article_words: number | null;
  x_enabled: number;
  state: XSummary["status"];
  group_id: string | null;
  version: string | null;
  handle: string | null;
  name: string | null;
  title: string | null;
  post_count: number | null;
  partial: number | null;
  expires_at: number | null;
};

export function xSummary(
  db: Database,
  bookmark: BookmarkRecord,
  available: boolean,
): XSummary | undefined {
  const address = xAddress(bookmark.url);
  if (!address || bookmark.extractionStatus === "complete") return;
  const row = available
    ? db.get<SummaryRow>(
        `SELECT u.x_enabled,s.state,s.post_id,t.article_words,t.id AS group_id,t.version,t.title,t.handle,t.name,t.post_count,t.partial,t.expires_at
     FROM x_saves s JOIN users u ON u.id=s.user_id
     LEFT JOIN x_threads t ON t.id=s.thread_id AND t.user_id=s.user_id AND t.expires_at>?
     WHERE s.bookmark_id=? AND s.user_id=?`,
        Date.now(),
        bookmark.id,
        bookmark.userId,
      )
    : null;
  const title =
    bookmark.titleSource === "user"
      ? bookmark.title
      : row?.title || xTitle(bookmark.title, address.handle);
  return {
    post_id: row?.post_id || address.id,
    title,
    article: address.article || row?.article_words != null,
    words: row?.article_words ?? 0,
    enabled: !!row?.x_enabled,
    status: row?.state === "ready" && !row.version ? "link" : (row?.state ?? "link"),
    handle: row?.handle ?? address.handle,
    name: row?.name ?? null,
    group_id: row?.group_id ?? null,
    version: row?.version ?? null,
    count: row?.post_count ?? 0,
    partial: !!row?.partial,
    expires_at: row?.expires_at ?? null,
  };
}

export function threadBody(db: Database, user: string, bookmark: string) {
  return db.get<{ body: string; version: string }>(
    `SELECT t.body,t.version FROM x_threads t JOIN x_saves s ON t.id=s.thread_id AND t.user_id=s.user_id
     JOIN users u ON u.id=t.user_id
     WHERE s.user_id=? AND s.bookmark_id=? AND u.x_enabled AND t.expires_at>?`,
    user,
    bookmark,
    Date.now(),
  );
}

import {
  ARTICLE_CONTENT_MAX_BYTES,
  xThreadSchema,
  xTitle,
  type XThread,
  type XSummary,
} from "@url-keep/shared";
import type { Database } from "../database";
import type { ServerContext } from "../types";
import { makeId } from "../utils";
import { imageLinks } from "./content";
import { DAY, LookupFailure, RETENTION, lookupThread, type Lookup } from "./thread";

type Job = { bookmark_id: string; user_id: string; post_id: string; attempts: number; lease: string };

// Two windows can be joined only where they agree on both the posts and the
// direction of every edge. Two continuations of the same parent are siblings.
export function joinWindows(old: XThread, fresh: XThread): XThread | null {
  const i = old.posts.findIndex((p) => fresh.posts.some((n) => n.id === p.id));
  if (i < 0) return null;
  const j = fresh.posts.findIndex((n) => n.id === old.posts[i].id);
  const offset = i - j;
  for (let k = i; k < old.posts.length && k - offset < fresh.posts.length; k++) {
    const p = old.posts[k],
      q = fresh.posts[k - offset];
    if (p.id !== q.id || p.author_id !== q.author_id || p.parent !== q.parent) return null;
  }
  if (offset <= 0 && fresh.posts.length + offset >= old.posts.length) {
    return { ...fresh, images: combineImages(old, fresh, fresh.posts) };
  }
  const posts = [
    ...old.posts.slice(0, i),
    ...fresh.posts,
    ...old.posts.slice(offset + fresh.posts.length),
  ];
  // The overlap always starts at the first element of at least one input.
  if (
    posts.length > 100 ||
    new Set(posts.map((p) => p.id)).size !== posts.length ||
    Buffer.byteLength(JSON.stringify(posts)) > ARTICLE_CONTENT_MAX_BYTES - 1000
  )
    return null;
  const branches = new Set([...old.branches, ...fresh.branches]);
  for (const post of posts) branches.delete(post.id);
  return {
    ...fresh,
    posts,
    branches: [...branches].slice(0, 10),
    earlier: offset > 0 ? old.earlier : fresh.earlier,
    later: offset + fresh.posts.length < old.posts.length ? old.later : fresh.later,
    images: combineImages(old, fresh, posts),
    // An incomplete refresh must never extend the lifetime of unseen posts.
    checked_at: Math.min(old.checked_at, fresh.checked_at),
  };
}

function combineImages(old: XThread, fresh: XThread, posts: XThread["posts"]) {
  const images: XThread["images"] = {};
  let remaining = 2_001_000;
  for (const url of imageLinks(posts)) {
    const image = fresh.images[url] ?? old.images[url];
    if (image && image.length <= remaining) {
      images[url] = image;
      remaining -= image.length;
    }
  }
  return images;
}

function removeWithdrawn(db: Database, user: string, ids: Set<string>) {
  // A withdrawn post can also be nested as a quote. Purge every affected copy
  // and retain all original links. A subsequent check can recover the remainder.
  for (const id of ids) {
    db.run(
      `DELETE FROM x_threads WHERE user_id=? AND id IN
       (SELECT thread_id FROM x_members WHERE user_id=? AND post_id=?)`,
      user,
      user,
      id,
    );
    db.run(
      `UPDATE x_saves SET state='unavailable',lease=NULL,next_at=NULL
      WHERE user_id=? AND post_id=?`,
      user,
      id,
    );
  }
}

function publish(db: Database, job: Job, received: XThread) {
  const user = job.user_id;
  let thread = received;
  const ids = JSON.stringify(thread.posts.map((p) => p.id));
  const matches = db.all<{ id: string }>(
    `SELECT t.id FROM x_threads t WHERE t.user_id=? AND t.expires_at>? AND t.id IN (
       SELECT thread_id FROM x_members WHERE user_id=? AND quoted=0 AND post_id IN (SELECT value FROM json_each(?))
     ) ORDER BY t.rowid LIMIT 10`,
    user,
    Date.now(),
    user,
    ids,
  );
  // Preserve a stable group ID even if the opening post was discovered later.
  const groups: string[] = [];
  for (const match of matches) {
    const record = db.get<{ body: string }>(
      "SELECT body FROM x_threads WHERE user_id=? AND id=?",
      user,
      match.id,
    );
    if (!record) continue;
    const previous = JSON.parse(record.body) as XThread;
    const joined = joinWindows(previous, thread);
    if (joined) {
      groups.push(match.id);
      thread = joined;
    }
  }

  const group = groups[0] ?? makeId();
  const first = thread.posts[0];
  const title = first.headline || xTitle(first.parts.map((part) => part.text).join(""), first.handle);
  const article = thread.posts.find((p) => p.headline);
  const wordCount = article
    ? (article.blocks ?? []).reduce(
        (n, block) =>
          n +
          (block.parts
            .map((p) => p.text)
            .join("")
            .match(/\S+/gu)?.length ?? 0),
        0,
      )
    : null;
  const partial =
    thread.earlier || thread.later || !!thread.branches.length || thread.posts.some((p) => p.preview);
  const json = JSON.stringify(xThreadSchema.parse(thread));

  if (groups.length > 1) {
    for (const id of groups.slice(1)) db.run("DELETE FROM x_threads WHERE id=? AND user_id=?", id, user);
  }
  db.run(
    `INSERT INTO x_threads(id,user_id,version,title,name,handle,post_count,partial,checked_at,expires_at,last_attempt,body,article_words)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET version=excluded.version,title=excluded.title,name=excluded.name,
       handle=excluded.handle,article_words=excluded.article_words,post_count=excluded.post_count,partial=excluded.partial,
       checked_at=excluded.checked_at,last_attempt=excluded.last_attempt,expires_at=excluded.expires_at,body=excluded.body
     WHERE x_threads.user_id=excluded.user_id`,
    group,
    user,
    thread.version,
    title,
    first.name,
    first.handle,
    thread.posts.length,
    Number(partial),
    thread.checked_at,
    thread.checked_at + RETENTION,
    Date.now(),
    json,
    wordCount,
  );
  db.run("DELETE FROM x_members WHERE thread_id=?", group);
  const member = db.connection.prepare(
    "INSERT OR IGNORE INTO x_members(user_id,thread_id,post_id,quoted,article_id,post_number) VALUES(?,?,?,?,?,?)",
  );
  for (const [index, post] of thread.posts.entries()) {
    member.run(user, group, post.id, 0, post.article_id ?? null, index + 1);
    // On X, /i/article can name the internal draft ID. Associate it only
    // when an actual published status proves the mapping for this account.
    if (post.article_id)
      db.run(
        "UPDATE x_saves SET post_id=? WHERE user_id=? AND article_ref=?",
        post.id,
        user,
        post.article_id,
      );
    if (post.quote) member.run(user, group, post.quote.id, 1, null, null);
  }
  // Never move a save from another branch simply because the roots coincide.
  db.run(
    `UPDATE x_saves SET state='ready',thread_id=?,lease=NULL,next_at=NULL,attempts=0
     WHERE user_id=? AND (thread_id IS NULL OR thread_id=? OR bookmark_id=?)
       AND post_id IN (SELECT post_id FROM x_members WHERE thread_id=? AND quoted=0)`,
    group,
    user,
    group,
    job.bookmark_id,
    group,
  );
  db.run(
    `DELETE FROM x_threads WHERE user_id=? AND NOT EXISTS
    (SELECT 1 FROM x_saves WHERE thread_id=x_threads.id)`,
    user,
  );
}

function hasLease(db: Database, job: Job) {
  return db.get(`SELECT 1 FROM x_saves WHERE bookmark_id=? AND lease=?`, job.bookmark_id, job.lease);
}

function finishFailure(db: Database, job: Job, error: unknown) {
  const retry = error instanceof LookupFailure && error.retryable && job.attempts < 3;
  let state: XSummary["status"] = "error";
  if (String(error).includes("library_limit")) state = "quota";
  if (error instanceof LookupFailure && [403, 404, 410].includes(error.code)) state = "unavailable";
  const next = retry
    ? Date.now() +
      Math.max(error.delay, 30_000 * 2 ** (job.attempts - 1) + Math.floor(Math.random() * 5000))
    : null;
  // A failed daily check must wait another day without extending the copy's lifetime.
  if (state === "error" && next === null) {
    db.run(
      "UPDATE x_threads SET last_attempt=? WHERE id=(SELECT thread_id FROM x_saves WHERE bookmark_id=? AND lease=?)",
      Date.now(),
      job.bookmark_id,
      job.lease,
    );
  }
  db.run(
    `UPDATE x_saves SET state=?,lease=NULL,next_at=? WHERE bookmark_id=? AND lease=?`,
    state,
    next,
    job.bookmark_id,
    job.lease,
  );
}

export async function runOneX(
  env: Pick<ServerContext, "DB" | "FETCH_PAGE" | "X_THREADS">,
  stop = new AbortController().signal,
) {
  if (env.X_THREADS !== "true" || !env.FETCH_PAGE || stop.aborted) return false;
  const db = env.DB;
  const job = db.get<Job>(
    `UPDATE x_saves SET lease=?,next_at=?,attempts=attempts+1
     WHERE bookmark_id=(SELECT bookmark_id FROM x_saves WHERE next_at<=? ORDER BY next_at LIMIT 1)
     RETURNING bookmark_id,user_id,post_id,attempts,lease`,
    makeId(),
    Date.now() + 60_000,
    Date.now(),
  );
  if (!job) return false;
  try {
    if (job.attempts > 3) throw new LookupFailure(0);
    const result: Lookup = await lookupThread(job.post_id, env.FETCH_PAGE, stop);
    if (stop.aborted || !hasLease(db, job)) return true;
    // Do not roll back a confirmed withdrawal even if the new copy exceeds quota.
    if (result.withdrawn.size) db.transaction(() => removeWithdrawn(db, job.user_id, result.withdrawn));
    if (result.thread && hasLease(db, job)) db.transaction(() => publish(db, job, result.thread!));
  } catch (error) {
    if (hasLease(db, job)) db.transaction(() => finishFailure(db, job, error));
  }
  return true;
}

// Revalidate once a day for active libraries. No bulk lookup of old link-only
// saves. Failures have their own retry budget and cannot requeue on every tick.
export function maintainX(db: Database, enabled: boolean) {
  const now = Date.now();
  db.run("DELETE FROM x_threads WHERE expires_at<=?", now);
  if (!enabled) {
    db.transaction(() => {
      db.run("DELETE FROM x_threads");
      db.run(
        "UPDATE x_saves SET next_at=NULL,lease=NULL,state='link' WHERE state!='link' OR next_at IS NOT NULL",
      );
    });
    return;
  }
  db.run(
    `UPDATE x_saves SET state='loading',next_at=?,attempts=0 WHERE bookmark_id IN (
       SELECT min(s.bookmark_id) FROM x_saves s JOIN x_threads t ON s.thread_id=t.id
       WHERE t.last_attempt<?
       AND EXISTS(SELECT 1 FROM access_tokens a WHERE a.user_id=s.user_id
         AND a.revoked_at IS NULL AND a.last_used_at>?)
       GROUP BY t.id HAVING min(s.state IN ('ready','error') AND s.next_at IS NULL)=1 LIMIT 5)`,
    now,
    now - DAY,
    new Date(now - DAY).toISOString(),
  );
}

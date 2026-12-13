import { isVideoPage, videoIdentity, videoInfo } from "@url-keep/shared";
import type { Database } from "./database";
import { deriveFallbackTitle } from "./utils";

// This runs inside the migration transaction. Preserve any existing reader copy
// and its public links, even if its URL now looks like a video.
export function migrateVideos(db: Database) {
  type Row = {
    id: string;
    url: string;
    normalized_url: string;
    title: string;
    title_source: string;
    site_name: string | null;
    image_url: string | null;
    protected: number;
  };
  for (const { id: user } of db.all<{ id: string }>("SELECT id FROM users")) {
    const groups = new Map<string, Row[]>();
    const rows = db.all<Row>(
      `SELECT id,url,normalized_url,title,title_source,site_name,image_url,
      (share_id IS NOT NULL OR EXISTS(SELECT 1 FROM article_content a WHERE a.bookmark_id=b.id
      AND a.extraction_status='complete')) AS protected FROM bookmarks b WHERE user_id=?
      ORDER BY updated_at DESC,id`,
      user,
    );
    for (const row of rows) {
      if (!isVideoPage(row.url)) continue;
      const key = videoIdentity(row.url) ?? row.normalized_url;
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
    for (const [key, group] of groups) {
      if (group.some((row) => row.protected)) continue;
      const keep =
        group.find((row) => row.title_source === "user") ??
        group.find((row) => row.title_source === "client") ??
        group[0];
      const url = group.find((row) => videoInfo(row.url)?.start)?.url ?? keep.url;
      for (const row of group) if (row !== keep) db.run("DELETE FROM bookmarks WHERE id=?", row.id);
      db.run("DELETE FROM extraction_jobs WHERE bookmark_id=?", keep.id);
      db.run("DELETE FROM article_content WHERE bookmark_id=?", keep.id);
      db.run(
        `UPDATE bookmarks SET bucket='videos',normalized_url=?,url=?,title=?,image_url=?,site_name=? WHERE id=?`,
        key,
        url,
        keep.title_source === "fallback" ? deriveFallbackTitle(key) : keep.title,
        keep.image_url ?? group.find((row) => row.image_url)?.image_url ?? null,
        keep.site_name ?? group.find((row) => row.site_name)?.site_name ?? null,
        keep.id,
      );
    }
  }
  db.run("INSERT INTO video_metadata(bookmark_id) SELECT id FROM bookmarks WHERE bucket='videos'");
}

const day = 86400000;
// How long to wait before each retry of a failed lookup. After the last one, stop asking.
const RETRY_AFTER = [60_000, 600_000, 3600_000, day];

type Found = { title: string; channel: string | null; image: string | null };

// null: this link has no provider to ask. "gone": the provider no longer shows the video.
async function metadata(
  url: string,
  request: typeof fetch,
  signal: AbortSignal,
): Promise<Found | "gone" | null> {
  const video = videoInfo(url);
  const identity = videoIdentity(url);
  if (!video || !identity) return null;
  const endpoint = {
    youtube: "https://www.youtube.com/oembed",
    vimeo: "https://vimeo.com/api/oembed.json",
    loom: "https://www.loom.com/v1/oembed",
    file: null,
  }[video.provider];
  if (!endpoint) return null;
  const target = new URL(endpoint);
  target.searchParams.set("url", identity);
  target.searchParams.set("format", "json");
  const response = await request(target, { signal, redirect: "error" });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (response.status === 404 || response.status === 403) return "gone";
    throw new Error("Provider unavailable");
  }
  const reader = response.body.getReader();
  let text = "";
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > 65536) throw new Error("Oversized metadata");
    }
  } finally {
    await reader.cancel();
  }
  const data = JSON.parse(text + decoder.decode());
  const clean = (s: unknown, n: number) =>
    typeof s === "string" ? s.trim().slice(0, n) || null : null;
  const title = clean(data.title, 300);
  if (!title) throw new Error("No title");
  const image = clean(data.thumbnail_url, 2048);
  const thumbnail = image && URL.canParse(image) ? new URL(image) : null;
  return {
    title,
    channel: clean(data.author_name, 120),
    image:
      thumbnail &&
      thumbnail.protocol === "https:" &&
      !thumbnail.username &&
      !thumbnail.password &&
      /(^|\.)(ytimg\.com|vimeocdn\.com|loom\.com|loomcdn\.com)$/.test(thumbnail.hostname)
        ? thumbnail.href
        : null,
  };
}

// Looks up one due video. The channel and thumbnail are the provider's: they are kept for 30
// days and refreshed before then, and dropped once the provider stops confirming them. The title
// is part of the save and stays.
export async function enrichVideo(db: Database, request: typeof fetch, signal: AbortSignal) {
  const row = db.get<{ id: string; url: string; attempts: number; expires_at: number | null }>(
    `
    SELECT b.id,b.url,v.attempts,v.expires_at FROM video_metadata v JOIN bookmarks b ON b.id=v.bookmark_id
    WHERE v.next_at<=? ORDER BY v.next_at LIMIT 1`,
    Date.now(),
  );
  if (!row) return;
  const now = Date.now();
  // Only what a lookup filled in has an expiry. What the save itself carried is not touched.
  const forget = () => {
    db.run("UPDATE video_metadata SET thumbnail=NULL,channel=NULL WHERE bookmark_id=?", row.id);
  };
  const stop = () => {
    db.run("DELETE FROM video_metadata WHERE bookmark_id=?", row.id);
  };
  let expires = row.expires_at;
  if (expires && expires <= now) {
    forget();
    expires = null;
  }
  let found: Found | "gone" | null;
  try {
    found = await metadata(row.url, request, AbortSignal.any([signal, AbortSignal.timeout(6000)]));
  } catch {
    if (signal.aborted) return;
    const wait = RETRY_AFTER[row.attempts];
    // Out of retries. What is still held lapses on schedule, with one more round of tries then.
    if (wait === undefined && !expires) return stop();
    db.run(
      "UPDATE video_metadata SET next_at=?,expires_at=?,attempts=? WHERE bookmark_id=?",
      wait === undefined ? expires : Math.min(now + wait, expires ?? Infinity),
      expires,
      wait === undefined ? 0 : row.attempts + 1,
      row.id,
    );
    return;
  }
  if (found === "gone" && expires) forget();
  if (found === null || found === "gone") return stop();
  db.transaction(() => {
    db.run(
      `UPDATE bookmarks SET title=CASE WHEN title_source='user' THEN title ELSE ? END,
      title_source=CASE WHEN title_source='user' THEN 'user' ELSE 'client' END
      WHERE id=? AND bucket='videos'`,
      found.title,
      row.id,
    );
    if (!found.image && !found.channel) {
      forget();
      return stop();
    }
    db.run(
      `UPDATE video_metadata SET next_at=?,expires_at=?,attempts=0,thumbnail=?,channel=?
      WHERE bookmark_id=?`,
      now + 28 * day,
      now + 30 * day,
      found.image,
      found.channel,
      row.id,
    );
  });
}

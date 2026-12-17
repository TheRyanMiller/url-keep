import { ARTICLE_CONTENT_MAX_BYTES, type XPost, type XThread } from "@url-keep/shared";
import { makeId } from "../utils";
import { imageLinks, normalizePost } from "./content";
import { array, object, snowflake } from "./value";

export const DAY = 86_400_000;
export const RETENTION = 30 * DAY;

export class LookupFailure extends Error {
  constructor(
    readonly code: number,
    readonly delay = 0,
  ) {
    super("Post lookup failed");
  }
  get retryable() {
    return !this.code || this.code === 429 || this.code >= 500;
  }
}

// Only the saved author's direct replies can join the reading order. The provider
// may return the focal post twice, an arbitrary subset of replies, or a fork.
export function chain(rows: XPost[], focal: string, blocked = new Set<string>()) {
  const index = new Map<string, XPost>();
  const invalid = new Set(blocked);
  for (const row of rows) {
    const previous = index.get(row.id);
    if (previous && (previous.author_id !== row.author_id || previous.parent !== row.parent))
      invalid.add(row.id);
    index.set(row.id, row);
  }
  for (const id of invalid) index.delete(id);
  const saved = index.get(focal);
  if (!saved) return null;
  const children = new Map<string, XPost[]>();
  for (const post of index.values()) {
    if (post.author_id !== saved.author_id || !post.parent) continue;
    const list = children.get(post.parent) ?? [];
    list.push(post);
    children.set(post.parent, list);
  }
  const posts = [saved];
  const visited = new Set([focal]);
  const branches = new Set<string>();
  let missing: string | null = null;
  let earlier = false;
  let later = false;
  const max = 100;
  while (posts[0].parent) {
    const parent = posts[0].parent;
    if (visited.has(parent))
      return { posts: [saved], earlier: true, later: true, branches: [], missing: null };
    const row = index.get(parent);
    if (row && row.author_id !== saved.author_id) break;
    if (!row || posts.length >= max) {
      earlier = true;
      if (!row && !invalid.has(parent) && posts.length < max) missing = parent;
      break;
    }
    for (const sibling of children.get(parent) ?? [])
      if (sibling.id !== posts[0].id) branches.add(sibling.id);
    visited.add(parent);
    posts.unshift(row);
  }
  for (;;) {
    const next = children.get(posts.at(-1)!.id) ?? [];
    if (!next.length) break;
    if (next.length > 1 || posts.length >= max || visited.has(next[0].id)) {
      if (next.length > 1) next.forEach((p) => branches.add(p.id));
      later = true;
      break;
    }
    posts.push(next[0]);
    visited.add(next[0].id);
  }
  return { posts, earlier, later, missing, branches: [...branches].sort().slice(0, 10) };
}

async function bytes(response: Response, limit: number) {
  if (Number(response.headers.get("content-length")) > limit || !response.body) {
    await response.body?.cancel();
    throw new LookupFailure(413);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new LookupFailure(413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

function retryDelay(response: Response) {
  const value = response.headers.get("Retry-After");
  if (!value) return 0;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}

// Fetch bounded, display-sized renditions once on the server. Only raster files
// can enter the offline snapshot. A broken image must not cost the reader prose.
async function downloadImages(thread: XThread, fetcher: typeof fetch, signal: AbortSignal) {
  const urls = [...imageLinks(thread.posts)].slice(0, 16);
  let available = 1_500_000;
  const pending = urls.values();
  async function worker() {
    for (const url of pending) {
      if (available <= 0 || signal.aborted) return;
      try {
        const res = await fetcher(url, { redirect: "manual", signal, credentials: "omit" });
        const mime = res.headers.get("content-type")?.split(";")[0].toLowerCase();
        if (!res.ok || !mime || !["image/jpeg", "image/png", "image/webp"].includes(mime)) {
          await res.body?.cancel();
          continue;
        }
        const image = await bytes(res, Math.min(available, 400_000));
        if (image.length > available || !image.length) continue;
        available -= image.length;
        thread.images[url] = "data:" + mime + ";base64," + image.toString("base64");
      } catch {
        /* Original remains reachable from the reader. */
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
}

function isWithdrawn(entry: Record<string, unknown>) {
  return (
    object(entry.author).protected === true ||
    (entry.type === "tombstone" &&
      ["deleted", "private", "suspended", "blocked"].includes(String(entry.reason)))
  );
}

export type Lookup = { thread: XThread | null; withdrawn: Set<string>; failure?: LookupFailure };

export async function lookupThread(
  focal: string,
  fetcher: typeof fetch,
  stop = new AbortController().signal,
): Promise<Lookup> {
  if (!snowflake(focal)) throw new LookupFailure(400);
  const signal = AbortSignal.any([stop, AbortSignal.timeout(15_000)]);
  const seen = new Set<string>();
  const rows: XPost[] = [];
  const withdrawn = new Set<string>();
  let left = 2 * 1024 * 1024;
  let hinted = false;
  let knownGap = false;
  let failure: LookupFailure | undefined;
  async function query(route: "thread" | "conversation" | "status", id: string) {
    seen.add(route + id);
    const res = await fetcher("https://api.fxtwitter.com/2/" + route + "/" + id, {
      signal,
      credentials: "omit",
      redirect: "manual",
      headers: { Accept: "application/json" },
    });
    if (res.status !== 200) {
      await res.body?.cancel();
      throw new LookupFailure(res.status, retryDelay(res));
    }
    const body = await bytes(res, left);
    left -= body.length;
    const data = object(JSON.parse(body.toString("utf8")));
    if (data.code !== 200) throw new LookupFailure(typeof data.code === "number" ? data.code : 502);
    const status = object(data.status);
    if (status.id !== id || status.provider !== "twitter") throw new LookupFailure(502);
    const entries = [status, ...array(data.thread), ...array(data.replies)];
    let valid = false;
    for (const entry of entries) {
      const e = object(entry);
      const key = snowflake(e.id);
      if (!key || e.provider !== "twitter") continue;
      const quote = object(e.quote);
      const quoteID = snowflake(quote.id);
      if (quoteID && quote.provider === "twitter" && isWithdrawn(quote)) withdrawn.add(quoteID);
      if (e.type === "tombstone" || object(e.author).protected === true) {
        if (route !== "conversation") knownGap = true;
        if (isWithdrawn(e)) withdrawn.add(key);
        if (key === id && !withdrawn.has(key)) throw new LookupFailure(404);
        continue;
      }
      const post = normalizePost(e);
      if (!post) {
        if (route !== "conversation") knownGap = true;
        continue;
      }
      if (key === id) valid = true;
      if (
        key === focal &&
        /(?:\b1\s*\/\s*(?:[2-9]|\d{2,}|n)\b|🧵|\bthread\b)/iu.test(post.parts[0]?.text ?? "")
      )
        hinted = true;
      rows.push(post);
    }
    if (!valid && !withdrawn.has(id)) throw new LookupFailure(502);
  }
  const asFailure = (e: unknown) => (e instanceof LookupFailure ? e : new LookupFailure(0));
  try {
    await query("thread", focal);
  } catch (error) {
    const first = asFailure(error);
    if ((!first.retryable && first.code !== 413) || first.code === 429 || first.delay || signal.aborted)
      throw first;
    await query("status", focal);
    knownGap = true;
  }

  let result = chain(rows, focal, withdrawn);
  while (result && !withdrawn.has(focal)) {
    const tail = result.posts.at(-1)!.id;
    const parent = result.missing;
    let next: ["thread" | "conversation", string] | null = null;
    if (parent && !seen.has("thread" + parent)) next = ["thread", parent];
    else if (result.posts.length > 1 && !seen.has("thread" + tail)) next = ["thread", tail];
    else if (result.posts.length === 1 && hinted && !seen.has("conversation" + focal))
      next = ["conversation", focal];
    if (!next) break;
    if (seen.size >= 4 || !left || signal.aborted) {
      knownGap = true;
      break;
    }
    try {
      await query(...next);
      result = chain(rows, focal, withdrawn);
    } catch (err) {
      failure = asFailure(err);
      knownGap = true;
      break;
    }
  }
  if (withdrawn.has(focal)) return { thread: null, withdrawn };
  if (!result) throw new LookupFailure(502);
  const { posts, earlier, later, branches } = result;
  // The last page can carry a withdrawal for a quote on an earlier page.
  // Drop the reference before collecting image URLs or merging snapshots.
  for (const post of posts) {
    if (post.quote && withdrawn.has(post.quote.id)) {
      delete post.quote;
      post.quote_missing = true;
    }
  }
  const thread: XThread = {
    version: makeId(),
    checked_at: Date.now(),
    posts,
    earlier,
    later: later || (knownGap && !earlier) || (posts.length === 1 && hinted),
    branches,
    images: {},
  };
  // Trim at post boundaries, retaining the saved item even for very long notes.
  let total = Buffer.byteLength(JSON.stringify(thread));
  while (total > ARTICLE_CONTENT_MAX_BYTES && posts.length > 1) {
    const front = posts.at(-1)!.id === focal;
    if (front) thread.earlier = true;
    else thread.later = true;
    total -= Buffer.byteLength(JSON.stringify(front ? posts.shift() : posts.pop())) + 1;
  }
  if (total > ARTICLE_CONTENT_MAX_BYTES) throw new LookupFailure(413);
  await downloadImages(thread, fetcher, AbortSignal.any([signal, AbortSignal.timeout(6000)]));
  return { thread, withdrawn, failure };
}

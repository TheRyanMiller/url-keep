import { runOneX, maintainX } from "./x/worker";
import { enrichVideo } from "./video-metadata";
import { Store } from "./store";
import { runBookmarkExtraction } from "./extraction";
import { runOneNarrationCleanup } from "./cleanup";
import { narrationEnabled } from "./instance";
import type { ServerContext } from "./types";
import { nowIso, makeId } from "./utils";

export async function runOneExtraction(env: Pick<ServerContext, "DB" | "FETCH_PAGE">) {
  const db = env.DB;
  const lease = makeId();
  const job = db.get<{ bookmark_id: string; attempts: number; force: number }>(
    `UPDATE extraction_jobs SET lease=?,next_at=?,attempts=attempts+1
    WHERE bookmark_id=(SELECT bookmark_id FROM extraction_jobs WHERE next_at<=? ORDER BY next_at LIMIT 1)
    RETURNING bookmark_id,attempts,force`,
    lease,
    Date.now() + 60000,
    Date.now(),
  );
  if (!job) return false;
  const store = new Store(db);
  let retry = false;
  try {
    const row = db.get<{ user_id: string }>(
      "SELECT user_id FROM bookmarks WHERE id=?",
      job.bookmark_id,
    );
    const bookmark = row && store.getBookmarkById(row.user_id, job.bookmark_id);
    if (bookmark && job.attempts <= 3) {
      const result = await runBookmarkExtraction({
        store,
        bookmark,
        force: !!job.force,
        fetchImpl: env.FETCH_PAGE,
      });
      retry =
        result.extractionStatus === "failed" &&
        (result.failureCode === "timeout" || result.failureCode === "fetch_error");
    }
  } catch {
    console.warn("Extraction attempt failed");
    retry = true;
  }
  if (retry && job.attempts < 3) {
    db.run(
      "UPDATE extraction_jobs SET next_at=?,lease=NULL WHERE bookmark_id=? AND lease=?",
      Date.now() + job.attempts * 60000,
      job.bookmark_id,
      lease,
    );
  } else {
    db.run("DELETE FROM extraction_jobs WHERE bookmark_id=? AND lease=?", job.bookmark_id, lease);
  }
  return true;
}

async function maintenance(env: ServerContext, signal: AbortSignal) {
  const db = env.DB;
  db.batch([
    ["DELETE FROM rate_limits WHERE reset_at<=?", Math.floor(Date.now() / 1000)],
    ["DELETE FROM account_codes WHERE expires_at<=?", nowIso()],
    ["DELETE FROM access_tokens WHERE expires_at<=? OR revoked_at IS NOT NULL", nowIso()],
  ]);
  maintainX(db, env.X_THREADS === "true");
  if (narrationEnabled(env)) {
    for (let i = 0; i < 5 && !signal.aborted; i++) if (!(await runOneNarrationCleanup(env))) break;
  }
}

export function startJobs(env: ServerContext) {
  const stop = new AbortController();
  // Schedule only after the previous run of this task settles.
  function loop(task: () => Promise<boolean | void>, interval: number) {
    let timer: NodeJS.Timeout;
    async function tick() {
      let delay = interval;
      try {
        if (await task()) delay = 50;
      } catch {
        console.error("Background task failed");
      }
      if (!stop.signal.aborted)
        timer = setTimeout(() => {
          active = tick();
        }, delay).unref();
    }
    let active = tick();
    return () => {
      clearTimeout(timer);
      return active;
    };
  }
  const extraction = loop(() => runOneExtraction(env), 2000);
  const threads = loop(() => runOneX(env, stop.signal), 1200);
  const metadata = loop(() => enrichVideo(env.DB, env.FETCH_PAGE ?? fetch, stop.signal), 1250);
  const cleanup = loop(() => maintenance(env, stop.signal), 60000);
  return async () => {
    stop.abort();
    await Promise.all([extraction(), cleanup(), metadata(), threads()]);
  };
}

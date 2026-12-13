import { expect, it, vi } from "vitest";
import { startJobs } from "./jobs";
import { testDatabase } from "./test-database";
import { saveBookmark } from "./save";

it("continues extracting during slow cleanup, never overlaps a task and drains on shutdown", async () => {
  const store = testDatabase();
  const db = store.db;
  db.run(
    "INSERT INTO narration_cleanup_jobs(service_job_id,next_attempt_at,created_at) VALUES('first','',''),('second','','')",
  );
  for (const page of ["first", "second", "third"]) {
    saveBookmark(store, "user-1", { url: "https://example.com/" + page, saved_via: "web" });
  }
  const slow = Promise.withResolvers<Response>();
  const cleanup = vi.fn(() => slow.promise);
  const article = () =>
    new Response("<article><p>" + "Subscriber text ".repeat(60) + "</p></article>", {
      headers: { "Content-Type": "text/html" },
    });
  const pending = Promise.withResolvers<Response>();
  const pages = vi.fn(async () => article()).mockImplementationOnce(() => pending.promise);
  vi.useFakeTimers();
  vi.stubGlobal("fetch", cleanup);
  try {
    const stop = startJobs({
      DB: db,
      PUBLIC_ORIGIN: "https://keep.example",
      TOKEN_PEPPER: "test",
      NARRATION_SERVICE_ORIGIN: "https://audio.example",
      NARRATION_SERVICE_TOKEN: "test",
      FETCH_PAGE: pages,
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(pages).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    pending.resolve(article());
    await vi.advanceTimersByTimeAsync(61000);
    expect(
      db.get("SELECT count(*) AS n FROM article_content WHERE extraction_status='complete'"),
    ).toEqual({ n: 3 });
    expect(cleanup).toHaveBeenCalledTimes(1);
    const drained = stop();
    slow.reject(new Error("offline"));
    await drained;
    await vi.advanceTimersByTimeAsync(120000);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(db.get("SELECT sum(attempt_count) AS n FROM narration_cleanup_jobs")).toEqual({ n: 1 });
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

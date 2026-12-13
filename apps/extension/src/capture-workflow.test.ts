import { expect, it, vi } from "vitest";
import { runCaptureWorkflow } from "./capture-workflow";

const request = { bookmarkId: "story", base: "original" };
it.each(["captured", "unchanged", "stale", "failed_pending", "failed_preserved"])(
  "shows the server's %s result even if a different article is returned",
  async (outcome) => {
    const result = { outcome, item: { article: { id: "other", status: "complete" } } };
    const captureBookmark = vi.fn().mockResolvedValue(result);
    expect(await runCaptureWorkflow(request, { captureBookmark }, async () => "html")).toEqual(result);
    expect(captureBookmark).toHaveBeenCalledWith("story", "html", "original", undefined);
  },
);
it("resends the reviewed page when a replacement is approved, not the tab as it is now", async () => {
  const review = { outcome: "review", review: { approval: "proof", saved_chars: 900, text: "Teaser" } };
  const captureBookmark = vi
    .fn()
    .mockResolvedValueOnce(review)
    .mockResolvedValueOnce({ outcome: "captured" });
  const capture = vi.fn().mockResolvedValueOnce("reviewed page").mockResolvedValue("changed page");
  const first = await runCaptureWorkflow(request, { captureBookmark }, capture);
  expect(first).toEqual({ ...review, html: "reviewed page" });
  if (first.outcome !== "review") throw Error(first.outcome);

  const reviewed = { approval: first.review.approval, html: first.html };
  expect(await runCaptureWorkflow({ ...request, reviewed }, { captureBookmark }, capture)).toEqual({
    outcome: "captured",
  });
  expect(capture).toHaveBeenCalledTimes(1);
  expect(captureBookmark).toHaveBeenLastCalledWith("story", "reviewed page", "original", "proof");
});
it("reports a stale approval as stale, without another capture or a newer base", async () => {
  const captureBookmark = vi.fn().mockResolvedValue({ outcome: "stale" });
  const capture = vi.fn();
  const reviewed = { approval: "proof", html: "reviewed page" };
  expect(await runCaptureWorkflow({ ...request, reviewed }, { captureBookmark }, capture)).toEqual({
    outcome: "stale",
  });
  expect(capture).not.toHaveBeenCalled();
  expect(captureBookmark).toHaveBeenCalledTimes(1);
  expect(captureBookmark).toHaveBeenCalledWith("story", "reviewed page", "original", "proof");
});
it("never assumes a failed upload was saved", async () => {
  const captureBookmark = vi.fn().mockRejectedValue(new Error("offline"));
  const reviewed = { approval: "proof", html: "reviewed page" };
  expect(
    await runCaptureWorkflow({ ...request, reviewed }, { captureBookmark }, async () => "html"),
  ).toEqual({ outcome: "unconfirmed" });
  expect(captureBookmark).toHaveBeenCalledWith("story", "reviewed page", "original", "proof");
});
it("leaves extraction to the server if the page is unavailable", async () => {
  const captureBookmark = vi.fn();
  expect(
    await runCaptureWorkflow({ bookmarkId: "story" }, { captureBookmark }, async () => null),
  ).toEqual({ outcome: "unavailable" });
  expect(captureBookmark).not.toHaveBeenCalled();
});

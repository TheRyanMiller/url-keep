import { expect, it, vi } from "vitest";
import { runCaptureWorkflow } from "./capture-workflow";

const request = { bookmarkId: "story", base: "original" };
it.each(["captured", "unchanged", "stale", "failed_pending", "failed_preserved", "review"])(
  "shows the server's %s result even if a different article is returned",
  async (outcome) => {
    const result = { outcome, item: { article: { id: "other", status: "complete" } } };
    const captureBookmark = vi.fn().mockResolvedValue(result);
    expect(await runCaptureWorkflow(request, { captureBookmark }, async () => "html")).toEqual(result);
    expect(captureBookmark).toHaveBeenCalledWith("story", "html", "original", undefined);
  },
);
it("sends approval with the reviewed version and never assumes a failed upload was saved", async () => {
  const captureBookmark = vi.fn().mockRejectedValue(new Error("offline"));
  expect(
    await runCaptureWorkflow(
      { ...request, approval: "proof" },
      { captureBookmark },
      async () => "html",
    ),
  ).toEqual({ outcome: "unconfirmed" });
  expect(captureBookmark).toHaveBeenCalledWith("story", "html", "original", "proof");
});
it("leaves extraction to the server if the page is unavailable", async () => {
  const captureBookmark = vi.fn();
  expect(
    await runCaptureWorkflow({ bookmarkId: "story" }, { captureBookmark }, async () => null),
  ).toEqual({ outcome: "unavailable" });
  expect(captureBookmark).not.toHaveBeenCalled();
});

import type { UrlKeepClient } from "@url-keep/api-client";
import type { CaptureResponse } from "@url-keep/shared";

type Review = Extract<CaptureResponse, { outcome: "review" }>;

export type CaptureRequest = {
  sessionId: string;
  tabId: number;
  bookmarkId: string;
  url: string;
  base?: string;
  // An approved replacement: the server's proof and the exact page it was given for.
  reviewed?: { approval: string; html: string };
};

// A review carries the page it describes, so approving it can send that page back.
export type CaptureResult =
  | Exclude<CaptureResponse, Review>
  | (Review & { html: string })
  | { outcome: "unavailable" | "unconfirmed" };

export async function runCaptureWorkflow(
  { bookmarkId, base, reviewed }: Pick<CaptureRequest, "bookmarkId" | "base" | "reviewed">,
  client: Pick<UrlKeepClient, "captureBookmark">,
  injectCapture: () => Promise<string | null>,
): Promise<CaptureResult> {
  // The tab may have changed since the review. An approval never covers a new capture.
  const html = reviewed ? reviewed.html : await injectCapture().catch(() => null);
  if (!html) return { outcome: "unavailable" };
  try {
    const result = await client.captureBookmark(bookmarkId, html, base, reviewed?.approval);
    return result.outcome === "review" ? { ...result, html } : result;
  } catch {
    return { outcome: "unconfirmed" };
  }
}

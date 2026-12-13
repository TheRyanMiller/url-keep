import type { UrlKeepClient } from "@url-keep/api-client";
import type { CaptureResponse } from "@url-keep/shared";

export type CaptureRequest = {
  sessionId: string;
  tabId: number;
  bookmarkId: string;
  url: string;
  base?: string;
  approval?: string;
};

export type CaptureResult = CaptureResponse | { outcome: "unavailable" | "unconfirmed" };

export async function runCaptureWorkflow(
  { bookmarkId, base, approval }: Pick<CaptureRequest, "bookmarkId" | "base" | "approval">,
  client: Pick<UrlKeepClient, "captureBookmark">,
  injectCapture: () => Promise<string | null>,
): Promise<CaptureResult> {
  const html = await injectCapture().catch(() => null);
  if (!html) return { outcome: "unavailable" };
  try {
    return await client.captureBookmark(bookmarkId, html, base, approval);
  } catch {
    return { outcome: "unconfirmed" };
  }
}

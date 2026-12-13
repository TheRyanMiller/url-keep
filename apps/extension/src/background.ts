import { connection, createClient } from "./settings";
import { runCaptureWorkflow, type CaptureRequest } from "./capture-workflow";

async function handleCapture(request: CaptureRequest) {
  const { sessionId, tabId, url } = request;
  const session = await connection(sessionId);
  const client = createClient(session.origin, session.token);
  return runCaptureWorkflow(request, client, async () => {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      files: ["capture.js"],
    });
    // The user may have navigated while we created the bookmark.
    const page = result?.result as { url: string; html?: string } | undefined;
    await connection(sessionId);
    return page?.url === url &&
      page.html &&
      new TextEncoder().encode(page.html).length <= session.captureBytes
      ? page.html
      : null;
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (_sender.id !== chrome.runtime.id || message.action !== "capture" || !message.sessionId)
    return undefined;

  handleCapture(message)
    .then(sendResponse)
    .catch(() => sendResponse({ outcome: "unconfirmed" }));
  return true;
});

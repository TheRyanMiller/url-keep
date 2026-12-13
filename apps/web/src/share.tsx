import { ApiError } from "@url-keep/api-client";
import { toReadableBookmarkUrl, type Bookmark } from "@url-keep/shared";
import { useState } from "react";
import { shareLink } from "./pwa";
import { useAuth, useOffline } from "./session";
import { toast } from "./toast";
import { Dialog, copyToClipboard, formatError } from "./ui";

// One tap shares. A reader link is published on first use; this device asks once before
// the first one, because it makes the saved copy readable by anyone with the link.
const NOTICE_SEEN = "url-keep:reader-link-notice";
// Links published from this tab before the next sync lists them.
const published = new Map<string, string>();

export type Shareable = Pick<Bookmark, "id" | "title" | "url" | "share_url" | "extraction_status"> & {
  articleId: string | null;
  preview: boolean;
};

function touchDevice() {
  return window.matchMedia?.("(pointer: coarse)").matches ?? false;
}

function noticeSeen() {
  try {
    return localStorage.getItem(NOTICE_SEEN) === "1";
  } catch {
    return false;
  }
}

function rememberNotice() {
  try {
    localStorage.setItem(NOTICE_SEEN, "1");
  } catch {
    // Private browsing: ask again next time.
  }
}

// Safari copies only during the click, so the clipboard gets the link as a promise.
async function copyWhenReady(link: Promise<string>) {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      const blob = link.then((url) => new Blob([url], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return;
    } catch {
      // Older engines refuse a pending item. Copy once the link is known.
    }
  }
  await copyToClipboard(await link);
}

// Phones open the share sheet; computers copy. Must start inside the click handler.
async function deliver(title: string, link: Promise<string>) {
  if (touchDevice() && typeof navigator.share === "function") {
    const url = await link;
    return shareLink({ title, url }, navigator.share.bind(navigator), copyToClipboard);
  }
  await copyWhenReady(link);
  return "copied" as const;
}

function announce(result: "shared" | "copied" | "aborted", copied = "link copied") {
  if (result === "copied") toast(copied);
}

function describe(caught: unknown) {
  // A refused clipboard or share sheet says nothing useful to a reader.
  if (!(caught instanceof ApiError)) return "couldn’t share link";
  if (caught.code === "preview_only") return "only a preview was saved";
  if (caught.code === "article_changed") return "the saved copy changed, open it and try again";
  return formatError(caught, "couldn’t share link");
}

// Any link, one tap: the share sheet on a phone, the clipboard on a computer.
export function sendLink(title: string, url: string) {
  return deliver(title, Promise.resolve(url))
    .then((result) => announce(result))
    .catch(() => toast.error("couldn’t share link"));
}

export function readerLink(item: Shareable) {
  return item.share_url ?? published.get(item.id) ?? null;
}

export function useSharing() {
  const { client, instance } = useAuth();
  const offline = useOffline();
  const [asking, setAsking] = useState<Shareable | null>(null);
  const [busy, setBusy] = useState(false);

  function canShareReaderView(item: Shareable) {
    if (readerLink(item)) return true;
    return (
      instance.capabilities.public_sharing &&
      offline.online &&
      item.extraction_status === "complete" &&
      !!item.articleId &&
      !item.preview
    );
  }

  function shareOriginal(item: Shareable) {
    void sendLink(item.title, toReadableBookmarkUrl(item.url));
  }

  function publishAndShare(item: Shareable) {
    const existing = readerLink(item);
    const link = existing
      ? Promise.resolve(existing)
      : client.enableBookmarkShare(item.id, item.articleId!).then(({ item: share }) => {
          if (!share.share_url) throw new Error("couldn’t create the reader link");
          published.set(item.id, share.share_url);
          void offline.refresh(true);
          return share.share_url;
        });
    setBusy(true);
    deliver(item.title, link)
      .then((result) => announce(result, existing ? "link copied" : "reader link copied"))
      .catch((caught) => {
        // Created, but the browser would not hand it on this late. The next tap is instant.
        if (!existing && published.has(item.id)) toast("reader link ready, share again to send it");
        else toast.error(describe(caught));
      })
      .finally(() => setBusy(false));
  }

  function shareReaderView(item: Shareable) {
    if (readerLink(item) || noticeSeen()) publishAndShare(item);
    else setAsking(item);
  }

  async function stopSharing(item: Shareable) {
    setBusy(true);
    try {
      await client.disableBookmarkShare(item.id);
      published.delete(item.id);
      toast("reader link turned off");
      await offline.refresh(true);
    } catch (caught) {
      toast.error(formatError(caught, "couldn’t turn off the reader link"));
    } finally {
      setBusy(false);
    }
  }

  const notice = asking ? (
    <Dialog onClose={() => setAsking(null)} title="share reader view?">
      <p>Anyone with the link can read your saved copy, including subscriber-only text.</p>
      <div className="dialog-actions">
        <button className="button button-secondary" onClick={() => setAsking(null)} type="button">
          cancel
        </button>
        <button
          className="button"
          data-autofocus
          data-haptic="light"
          onClick={() => {
            rememberNotice();
            setAsking(null);
            publishAndShare(asking);
          }}
          type="button"
        >
          share reader view
        </button>
      </div>
    </Dialog>
  ) : null;

  return { busy, canShareReaderView, shareOriginal, shareReaderView, stopSharing, notice };
}

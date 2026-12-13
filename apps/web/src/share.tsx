import { ApiError } from "@url-keep/api-client";
import { toReadableBookmarkUrl, type Bookmark } from "@url-keep/shared";
import { useState } from "react";
import { shareLink } from "./pwa";
import { useAuth, useOffline } from "./session";
import { toast } from "./toast";
import { Dialog, copyToClipboard, formatError } from "./ui";

// The original link, and a reader link that is already public, share in one tap. Publishing
// a new reader link asks first, every time: anyone with the link can read the saved copy.
export type Shareable = Pick<Bookmark, "id" | "title" | "url" | "share_url" | "extraction_status"> & {
  articleId: string | null;
};

function touchDevice() {
  return window.matchMedia?.("(pointer: coarse)").matches ?? false;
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
  if (caught.code === "article_changed") return "the saved copy changed, open it and try again";
  return formatError(caught, "couldn’t share link");
}

// Any link, one tap: the share sheet on a phone, the clipboard on a computer.
export function sendLink(title: string, url: string) {
  return deliver(title, Promise.resolve(url))
    .then((result) => announce(result))
    .catch(() => toast.error("couldn’t share link"));
}

export function useSharing() {
  const { client, instance } = useAuth();
  const offline = useOffline();
  const [asking, setAsking] = useState<Shareable | null>(null);
  const [busy, setBusy] = useState(false);

  function canShareReaderView(item: Shareable) {
    if (item.share_url) return true;
    return (
      instance.capabilities.public_sharing &&
      offline.online &&
      item.extraction_status === "complete" &&
      !!item.articleId
    );
  }

  function shareOriginal(item: Shareable) {
    void sendLink(item.title, toReadableBookmarkUrl(item.url));
  }

  function shareReaderView(item: Shareable) {
    if (item.share_url) void sendLink(item.title, item.share_url);
    else setAsking(item);
  }

  function publish(item: Shareable) {
    let created = false;
    const link = client.enableBookmarkShare(item.id, item.articleId!).then(({ item: share }) => {
      if (!share.share_url) throw new Error("couldn’t create the reader link");
      created = true;
      // The library has the link from here on, whatever becomes of the share sheet.
      void offline.setShareUrl(item.id, item.articleId, share.share_url);
      return share.share_url;
    });
    setBusy(true);
    deliver(item.title, link)
      .then((result) => announce(result, "reader link copied"))
      .catch((caught) => {
        // Created, but the browser would not hand it on this late. The next tap is instant.
        if (created) toast("reader link ready, share again to send it");
        else toast.error(describe(caught));
      })
      .finally(() => setBusy(false));
  }

  async function stopSharing(item: Shareable) {
    setBusy(true);
    try {
      await client.disableBookmarkShare(item.id);
      toast("reader link turned off");
      await offline.setShareUrl(item.id, item.articleId, null);
    } catch (caught) {
      toast.error(formatError(caught, "couldn’t turn off the reader link"));
    } finally {
      setBusy(false);
    }
  }

  const confirmation = asking ? (
    <Dialog onClose={() => setAsking(null)} title="publish reader copy?">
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
            setAsking(null);
            publish(asking);
          }}
          type="button"
        >
          publish reader copy
        </button>
      </div>
    </Dialog>
  ) : null;

  return { busy, canShareReaderView, shareOriginal, shareReaderView, stopSharing, confirmation };
}

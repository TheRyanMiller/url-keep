import { toReadableBookmarkUrl, type Bookmark } from "@url-keep/shared";
import { Link2, Share2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { shareLink } from "./pwa";
import { useAuth, useOffline } from "./session";
import { copyToClipboard, formatError } from "./ui";

export function ShareDialog({
  bookmark,
  articleId,
  onClose,
}: {
  bookmark: Bookmark;
  articleId: string | null;
  onClose: () => void;
}) {
  const { client, instance } = useAuth();
  const { online } = useOffline();
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reviewedId] = useState(articleId);
  const canPublish =
    !!reviewedId &&
    instance.capabilities.public_sharing &&
    online &&
    bookmark.extraction_status === "complete";

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    if (!canPublish) return;
    let active = true;
    setLoading(true);
    void client
      .getBookmarkShare(bookmark.id)
      .then(({ item }) => {
        if (active) setUrl(item.share_url);
      })
      .catch(() => {
        if (active) setStatus("couldn’t check reader link");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [bookmark.id, canPublish, client]);

  async function publish(enable: boolean) {
    setBusy(true);
    setStatus("");
    try {
      if (enable) {
        const { item } = await client.enableBookmarkShare(bookmark.id, reviewedId!);
        setUrl(item.share_url);
        setStatus("public link created");
      } else {
        await client.disableBookmarkShare(bookmark.id);
        setUrl(null);
        setStatus("public link revoked");
      }
    } catch (caught) {
      setStatus(formatError(caught, "couldn’t update reader link"));
    } finally {
      setBusy(false);
    }
  }

  async function send(link: string) {
    try {
      const result = await shareLink(
        { title: bookmark.title, url: link },
        navigator.share?.bind(navigator),
        copyToClipboard,
      );
      if (result === "copied") setStatus("link copied");
    } catch {
      setStatus("couldn’t share link");
    }
  }

  const verb = typeof navigator.share === "function" ? "share" : "copy";
  return (
    <dialog
      ref={dialog}
      className="confirm-dialog share-dialog"
      aria-labelledby="share-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="row-between">
        <h2 id="share-title">share</h2>
        <button className="icon-action" aria-label="close" disabled={busy} onClick={onClose}>
          <X size={17} />
        </button>
      </div>
      <p>{bookmark.title}</p>
      <button className="button" onClick={() => void send(toReadableBookmarkUrl(bookmark.url))}>
        <Link2 size={15} /> {verb} original link
      </button>
      {canPublish && (
        <section className="public-link">
          <h3>public reader link</h3>
          <p className="muted">
            Anyone with this link can read your saved copy, including subscriber-only text.
          </p>
          {loading ? (
            <span className="muted">checking…</span>
          ) : url ? (
            <>
              <input
                aria-label="public reader link"
                readOnly
                value={url}
                onFocus={(event) => event.target.select()}
              />
              <div className="inline-actions">
                <button
                  className="button secondary-button"
                  disabled={busy}
                  onClick={() => void send(url)}
                >
                  <Share2 size={15} /> {verb} reader link
                </button>
                <button className="text-action" disabled={busy} onClick={() => void publish(false)}>
                  revoke
                </button>
              </div>
            </>
          ) : (
            <button
              className="button secondary-button"
              disabled={busy}
              onClick={() => void publish(true)}
            >
              {busy ? "updating…" : "create public link"}
            </button>
          )}
        </section>
      )}
      {status && (
        <div className="muted" role="status">
          {status}
        </div>
      )}
    </dialog>
  );
}

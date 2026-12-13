import { toReadableBookmarkUrl, type Bookmark } from "@url-keep/shared";
import { Link2, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { haptic } from "./haptics";
import { shareLink } from "./pwa";
import { useAuth, useOffline } from "./session";
import { Dialog, copyToClipboard, formatError } from "./ui";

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
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [check, setCheck] = useState<"loading" | "ready" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [reviewedId] = useState(articleId);
  const canPublish =
    !!reviewedId &&
    instance.capabilities.public_sharing &&
    online &&
    bookmark.extraction_status === "complete";

  useEffect(() => {
    if (!canPublish) return;
    let active = true;
    setCheck("loading");
    setUrl(null);
    void client
      .getBookmarkShare(bookmark.id)
      .then(({ item }) => {
        if (!active) return;
        setUrl(item.share_url);
        setCheck("ready");
      })
      .catch(() => {
        if (active) setCheck("failed");
      });
    return () => {
      active = false;
    };
  }, [bookmark.id, canPublish, client, attempt]);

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
      haptic("success");
    } catch (caught) {
      haptic("error");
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
      if (result === "copied") {
        haptic("success");
        setStatus("link copied");
      }
    } catch {
      haptic("error");
      setStatus("couldn’t share link");
    }
  }

  const verb = typeof navigator.share === "function" ? "share" : "copy";
  return (
    <Dialog busy={busy} className="share-dialog" onClose={onClose} title="share">
      <p>{bookmark.title}</p>
      <button
        className="button button-block"
        data-autofocus
        data-haptic="light"
        onClick={() => void send(toReadableBookmarkUrl(bookmark.url))}
        type="button"
      >
        <Link2 aria-hidden="true" size={15} /> {verb} original link
      </button>
      {canPublish && (
        <section className="dialog-section">
          <h3>public reader link</h3>
          <p className="muted">
            Anyone with this link can read your saved copy, including subscriber-only text.
          </p>
          {check === "loading" ? (
            <span className="muted">checking…</span>
          ) : check === "failed" ? (
            <div className="inline-actions" role="alert">
              <span className="error">couldn’t check reader link</span>
              <button className="text-action" type="button" onClick={() => setAttempt(attempt + 1)}>
                retry
              </button>
            </div>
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
                  className="button button-secondary"
                  data-haptic="light"
                  disabled={busy}
                  onClick={() => void send(url)}
                  type="button"
                >
                  <Share2 aria-hidden="true" size={15} /> {verb} reader link
                </button>
                <button
                  className="text-action"
                  disabled={busy}
                  onClick={() => void publish(false)}
                  type="button"
                >
                  revoke
                </button>
              </div>
            </>
          ) : (
            <button
              className="button button-secondary"
              data-haptic="light"
              disabled={busy}
              onClick={() => void publish(true)}
              type="button"
            >
              {busy ? "updating…" : "create public link"}
            </button>
          )}
        </section>
      )}
      <div className="muted" role="status">
        {status}
      </div>
    </Dialog>
  );
}

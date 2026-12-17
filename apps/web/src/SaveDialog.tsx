import { ARTICLE_TITLE_MAX_CHARS, xAddress } from "@url-keep/shared";
import { useState, type FormEvent } from "react";
import { haptic } from "./haptics";
import { useAuth, useOffline } from "./session";
import { toast } from "./toast";
import { Dialog, formatError } from "./ui";

/** Finds the link in a share-target request or in pasted text. */
export function sharedUrl(params: URLSearchParams) {
  const text = params.get("text") ?? "";
  const links = (text.match(/https?:\/\/\S+/gi) ?? []).map(link => link.replace(/[.,;!?)\]]+$/, ""));
  const x = links.filter(link => xAddress(link));
  const raw = params.get("url")?.trim() || (x.length > 1 ? "" : x[0] || links[0]);
  return raw && /^https?:\/\//i.test(raw) && URL.canParse(raw) ? raw : "";
}

const OUTCOMES = {
  link_saved: "saved",
  queued: "saved · preparing a reader copy",
  preserved: "already saved · kept your copy",
};

export function SaveDialog({
  initialUrl,
  initialTitle,
  shared,
  onClose,
}: {
  initialUrl: string;
  initialTitle: string | null;
  shared: boolean;
  onClose: () => void;
}) {
  const { client } = useAuth();
  const { online, refresh } = useOffline();
  const [url, setUrl] = useState(initialUrl);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!online || busy) return;
    const value = url.trim();
    if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) {
      haptic("error");
      setError("enter a link starting with https:// or http://");
      return;
    }
    setError("");
    setBusy(true);
    try {
      const result = await client.saveBookmark({
        url: value,
        title:
          value === initialUrl
            ? initialTitle?.trim().slice(0, ARTICLE_TITLE_MAX_CHARS) || undefined
            : undefined,
        saved_via: shared ? "mobile_web" : "web",
      });
      // Back can dismiss the dialog while the request is in flight.
      if (form.isConnected) {
        toast(result.item.bookmark.x?.status === "loading" ? "saved · preparing X reader" :
          result.item.bookmark.bucket === "videos" ? "video saved" : OUTCOMES[result.outcome]);
        onClose();
      }
      void refresh(true);
    } catch (caught) {
      if (!form.isConnected) return;
      haptic("error");
      setError(formatError(caught, "save failed"));
      setBusy(false);
    }
  }

  return (
    <Dialog busy={busy} onClose={onClose} placement="top" title="add url">
      <form className="stack" noValidate onSubmit={save}>
        <label className="field">
          <span>page address</span>
          <input
            aria-describedby={error ? "save-error" : undefined}
            aria-invalid={error ? true : undefined}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            data-autofocus
            disabled={busy || !online}
            enterKeyHint="go"
            inputMode="url"
            onChange={(event) => {
              setUrl(event.target.value);
              setError("");
            }}
            onPaste={event => {
              const text = event.clipboardData.getData("text");
              if (!/\s/.test(text.trim())) return;
              const link = sharedUrl(new URLSearchParams({ text }));
              if (link && xAddress(link)) {
                event.preventDefault();
                setUrl(link);
                setError("");
              }
            }}
            placeholder="https://…"
            spellCheck={false}
            type="url"
            value={url}
          />
        </label>
        {!online && <p className="muted">saving requires a connection</p>}
        {error && (
          <p className="error" id="save-error" role="alert">
            {error}
          </p>
        )}
        <button
          className="button button-block"
          data-haptic="light"
          disabled={busy || !online || !url.trim()}
          type="submit"
        >
          {busy ? "saving…" : "save"}
        </button>
      </form>
    </Dialog>
  );
}

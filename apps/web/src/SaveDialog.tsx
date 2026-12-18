import { ARTICLE_TITLE_MAX_CHARS, xAddress } from "@url-keep/shared";
import { useState, type FormEvent } from "react";
import { haptic } from "./haptics";
import { useOffline } from "./session";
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
  const { manager, online, refresh } = useOffline();
  const [url, setUrl] = useState(initialUrl);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (busy) return;
    const value = url.trim();
    if (!/^https?:\/\//i.test(value) || !URL.canParse(value) || value.length > 8192 ||
        new URL(value).username || new URL(value).password) {
      haptic("error");
      setError("enter a link starting with https:// or http://");
      return;
    }
    setError("");
    setBusy(true);
    try {
      await manager.queue([{ kind: "save", input: {
        url: value,
        title:
          value === initialUrl
            ? initialTitle?.trim().slice(0, ARTICLE_TITLE_MAX_CHARS) || undefined
            : undefined,
        saved_via: shared ? "mobile_web" : "web",
      } }]);
      // Back can dismiss the dialog while the local write is in flight.
      if (form.isConnected) {
        toast(online ? "saved on this device" : "saved · will send when online");
        onClose();
      }
      if (online) void refresh(true);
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
            disabled={busy}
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
        {!online && <p className="muted">We’ll send the link when you’re back online.</p>}
        {error && (
          <p className="error" id="save-error" role="alert">
            {error}
          </p>
        )}
        <button
          className="button button-block"
          data-haptic="light"
          disabled={busy || !url.trim()}
          type="submit"
        >
          {busy ? "saving…" : "save"}
        </button>
      </form>
    </Dialog>
  );
}

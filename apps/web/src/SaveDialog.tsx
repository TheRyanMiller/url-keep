import { ARTICLE_TITLE_MAX_CHARS, xAddress } from "@url-keep/shared";
import { Link2, PencilLine, X } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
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

/** Accept an address typed like example.org, without turning arbitrary text into a URL. */
function pageAddress(input: string) {
  const raw = input.trim();
  if (/\s+https?:\/\//i.test(raw)) return;
  const hasScheme = /^https?:\/\//i.test(raw);
  if (!hasScheme && !/^[^\s:/?#@\\]+\.[^\s:/?#@\\]+(?::\d+)?(?:[/?#]|$)/.test(raw)) return;
  const value = hasScheme ? raw : "https://" + raw;
  if (value.length > 8192 || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.username || url.password || !url.hostname) return;
  return value;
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
  const [title, setTitle] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const address = useRef<HTMLInputElement>(null);
  const id = useId();
  const suppliedTitle = url.trim() === initialUrl ? initialTitle?.trim().slice(0, ARTICLE_TITLE_MAX_CHARS) : undefined;

  function updateAddress(value: string) {
    if (title === suppliedTitle && value.trim() !== initialUrl) setTitle(undefined);
    setUrl(value);
    setError("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (busy) return;
    const value = pageAddress(url);
    if (!value) {
      haptic("error");
      setError("Enter a valid web address, like example.com.");
      address.current?.focus();
      return;
    }
    setError("");
    setBusy(true);
    try {
      await manager.queue([{ kind: "save", input: {
        url: value,
        title: (title ?? suppliedTitle)?.trim() || undefined,
        saved_via: shared ? "mobile_web" : "web",
      } }]);
      // Back can dismiss the dialog while the local write is in flight.
      if (form.isConnected) {
        toast(online ? "Saved on this device" : "Saved · Will send when online");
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
    <Dialog busy={busy} onClose={onClose} placement="top" title="Add link">
      <form className="stack" noValidate onSubmit={save}>
        <div className="input-affix">
          <Link2 aria-hidden="true" size={18} />
          <input
            aria-label="Page address"
            aria-describedby={error ? "save-error" : undefined}
            aria-invalid={error ? true : undefined}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            data-autofocus
            disabled={busy}
            enterKeyHint="go"
            inputMode="url"
            onChange={event => updateAddress(event.target.value)}
            onPaste={event => {
              const text = event.clipboardData.getData("text").trim();
              if (!/\s/.test(text)) return;
              const link = sharedUrl(new URLSearchParams({ text }));
              // Don't guess when a paste contains several unrelated addresses.
              if (link && (xAddress(link) || text.match(/https?:\/\//gi)?.length === 1)) {
                event.preventDefault();
                updateAddress(link);
              }
            }}
            placeholder="https://example.com"
            ref={address}
            spellCheck={false}
            type="url"
            value={url}
          />
          {url && (
            <button aria-label="Clear URL" className="input-affix-action" type="button" disabled={busy}
              onClick={() => { updateAddress(""); address.current?.focus(); }}>
              <X aria-hidden="true" size={17} />
            </button>
          )}
        </div>
        {title !== undefined && (
          <label className="field" id={id}>
            <span>Title (optional)</span>
            <input autoFocus disabled={busy} maxLength={ARTICLE_TITLE_MAX_CHARS} placeholder="Use the page title"
              onChange={event => setTitle(event.target.value)} value={title} />
          </label>
        )}
        {!online && <p className="muted">We’ll send the link when you’re back online.</p>}
        {error && (
          <p className="error" id="save-error" role="alert">
            {error}
          </p>
        )}
        <div className="save-actions">
          <button aria-controls={title !== undefined ? id : undefined} aria-expanded={title !== undefined}
            className="title-toggle" type="button" disabled={busy}
            onClick={() => {
              if (title === undefined) setTitle(suppliedTitle ?? "");
              else { setTitle(undefined); address.current?.focus(); }
            }}>
            <PencilLine aria-hidden="true" size={16} />
            {title !== undefined ? "Reset title" : suppliedTitle ? "Edit title" : "Add title"}
          </button>
          <button className="button" data-haptic="light" disabled={busy || !url.trim()} type="submit">
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

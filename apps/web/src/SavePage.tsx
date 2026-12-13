import { type BookmarkSaveResponse } from "@url-keep/shared";
import { Check } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { useAuth, useOffline } from "./session";
import { PageHeader, formatError } from "./ui";

function sharedUrl(params: URLSearchParams) {
  const raw = params.get("url")?.trim() || params.get("text")?.match(/https?:\/\/\S+/i)?.[0];
  return raw && /^https?:\/\//i.test(raw) && URL.canParse(raw) ? raw : "";
}

export function SavePage({ shared = false }: { shared?: boolean }) {
  const { client } = useAuth();
  const { online, refresh } = useOffline();
  const [params] = useSearchParams();
  const initial = shared ? sharedUrl(params) : "";
  const [url, setUrl] = useState(initial);
  const [saved, setSaved] = useState<BookmarkSaveResponse | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!online || busy) return;
    const value = url.trim();
    if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) {
      setError("enter a link starting with https:// or http://");
      return;
    }
    setError("");
    setBusy(true);
    try {
      const result = await client.saveBookmark({
        url: value,
        title: value === initial ? params.get("title")?.trim().slice(0, 300) || undefined : undefined,
        saved_via: shared ? "mobile_web" : "web",
      });
      setSaved(result);
      setUrl("");
      await refresh(true);
    } catch (caught) {
      setError(formatError(caught, "save failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <PageHeader back />
      <main className="add-url-form">
        <h1 className="page-title">add url</h1>
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="field">
            <span>page address</span>
            <input
              autoFocus={!initial}
              required
              type="url"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              placeholder="https://…"
              value={url}
              disabled={busy || !online}
              onChange={(event) => {
                setUrl(event.target.value);
                setError("");
                setSaved(null);
              }}
            />
          </label>
          <button className="button" disabled={busy || !online || !url.trim()}>
            {busy ? "saving…" : "save"}
          </button>
          {!online && <p className="muted">saving requires a connection</p>}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {saved && (
            <section className="saved" role="status">
              <Check size={17} /> saved {saved.item.bookmark.title}
              {saved.outcome === "preserved" && <p className="muted">saved copy kept</p>}
              {saved.outcome === "queued" && (
                <p className="muted">link saved. the server will try to prepare a reader copy.</p>
              )}
              <Link className="text-action" to="/">
                open reading list
              </Link>
            </section>
          )}
        </form>
      </main>
    </div>
  );
}

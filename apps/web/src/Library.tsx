import { classifyBookmarkUrl, toReadableBookmarkUrl, type Bookmark } from "@url-keep/shared";
import {
  ArrowUpRight,
  Check,
  Ellipsis,
  FileText,
  Link2,
  PencilLine,
  Play,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { resolveBookmarkDestination } from "./bookmark-destination";
import { getOfflineReadableBookmarkIds, type LibraryBookmark } from "./offline/db";
import { useAuth, useOffline } from "./session";
import { ShareDialog } from "./ShareDialog";
import { PageHeader, estimateReadMinutes, formatDate, formatError, getDomain } from "./ui";

let lastListPosition: { key: string; top: number } | undefined;
const tabs = ["all", "reading", "videos"] as const;
const sources = {
  web: "web",
  mobile_web: "mobile web",
  extension: "browser extension",
  ios_share: "iPhone",
};

export function DeleteConfirmation({
  bookmark,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  bookmark: Bookmark;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      aria-labelledby="delete-bookmark-title"
      className="confirm-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
      ref={dialogRef}
    >
      <h2 id="delete-bookmark-title">delete bookmark?</h2>
      <p>&ldquo;{bookmark.title}&rdquo;</p>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="confirm-dialog-actions">
        <button
          autoFocus
          className="button secondary-button"
          disabled={busy}
          onClick={onCancel}
          type="button"
        >
          cancel
        </button>
        <button className="button button-danger" disabled={busy} onClick={onConfirm} type="button">
          {busy ? "deleting…" : "delete"}
        </button>
      </div>
    </dialog>
  );
}

function BookmarkRow({
  bookmark,
  available,
  onDelete,
  onShare,
}: {
  bookmark: LibraryBookmark;
  available: boolean;
  onDelete: () => void;
  onShare: () => void;
}) {
  const auth = useAuth();
  const offline = useOffline();
  const location = useLocation();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [failedImage, setFailedImage] = useState<string>();
  const destination = resolveBookmarkDestination(bookmark, offline.online, available);
  const reader = destination.kind === "reader";
  const video = bookmark.bucket === "videos";
  const canRetry =
    classifyBookmarkUrl(bookmark.normalized_url).autoExtract &&
    bookmark.extraction_status !== "complete";
  const Icon = video ? Play : reader ? FileText : Link2;

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  async function update(action: "title" | "retry") {
    if (busy || !offline.online) return;
    setBusy(true);
    setError("");
    setOpen(false);
    try {
      if (action === "title") {
        await auth.client.updateBookmarkTitle(bookmark.id, { title: title.trim() });
        setEditing(false);
      } else {
        await auth.client.extractBookmark(bookmark.id);
      }
      await offline.refresh(true);
    } catch (caught) {
      setError(formatError(caught, "couldn’t update bookmark"));
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <form
        className="bookmark-row inline-edit"
        onSubmit={(event) => {
          event.preventDefault();
          void update("title");
        }}
      >
        <input
          autoFocus
          aria-label="title"
          required
          maxLength={300}
          disabled={busy}
          value={title}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !busy) setEditing(false);
          }}
          onChange={(event) => setTitle(event.target.value)}
        />
        <button
          className="icon-action"
          disabled={busy || !offline.online || !title.trim()}
          aria-label="save title"
        >
          <Check size={18} />
        </button>
        <button
          className="icon-action"
          type="button"
          disabled={busy}
          aria-label="cancel edit"
          onClick={() => {
            setEditing(false);
            setError("");
          }}
        >
          <X size={18} />
        </button>
        {error && (
          <span role="alert" className="error">
            {error}
          </span>
        )}
      </form>
    );
  }

  const content = (
    <>
      <Icon className="item-type" aria-hidden="true" size={17} strokeWidth={1.6} />
      <span className="bookmark-copy">
        <span className="bookmark-title">
          {bookmark.title}
          {destination.kind === "source" && <ArrowUpRight aria-label="opens original" size={14} />}
        </span>
        <span className="bookmark-meta">
          <span>{getDomain(bookmark.url).replace(/^www\./, "")}</span>
          {reader && bookmark.wordCount > 0 && (
            <span>{estimateReadMinutes(bookmark.wordCount)} min read</span>
          )}
          {video && <span>video</span>}
          {canRetry && offline.online && (
            <span>
              {busy
                ? "retrying…"
                : bookmark.extraction_status === "pending"
                  ? "preparing reader…"
                  : "link only"}
            </span>
          )}
          {destination.kind === "unavailable" && <span>online only</span>}
          <time dateTime={bookmark.created_at} title={`saved via ${sources[bookmark.saved_via]}`}>
            {formatDate(bookmark.created_at)}
          </time>
        </span>
      </span>
      {bookmark.image_url && bookmark.image_url !== failedImage && (
        <img
          className="bookmark-image"
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          src={bookmark.image_url}
          onError={() => setFailedImage(bookmark.image_url!)}
        />
      )}
    </>
  );

  return (
    <article className="bookmark-row">
      {destination.kind === "reader" ? (
        <Link
          className="bookmark-link"
          to={destination.href}
          state={{ from: "/" + location.search }}
          onClick={() => {
            lastListPosition = { key: location.key, top: window.scrollY };
          }}
        >
          {content}
        </Link>
      ) : destination.kind === "source" ? (
        <a className="bookmark-link" href={destination.href} target="_blank" rel="noopener noreferrer">
          {content}
        </a>
      ) : (
        <span className="bookmark-link is-disabled" aria-disabled="true">
          {content}
        </span>
      )}
      <div ref={menu} className="row-menu">
        <button
          ref={trigger}
          className="icon-action"
          aria-label={`options for ${bookmark.title}`}
          aria-expanded={open}
          disabled={busy}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setAbove(window.innerHeight - rect.bottom < 230 && rect.top > 230);
            setOpen(!open);
          }}
        >
          <Ellipsis size={19} />
        </button>
        {open && (
          <div
            role="group"
            aria-label="bookmark actions"
            className={`menu${above ? " above" : ""}`}
            onClick={() => setOpen(false)}
          >
            {reader && offline.online && (
              <a href={toReadableBookmarkUrl(bookmark.url)} target="_blank" rel="noopener noreferrer">
                <ArrowUpRight /> open original
              </a>
            )}
            <button onClick={onShare}>
              <Share2 /> share
            </button>
            <button
              disabled={!offline.online}
              onClick={() => {
                setTitle(bookmark.title);
                setError("");
                setEditing(true);
              }}
            >
              <PencilLine /> edit title
            </button>
            {canRetry && (
              <button
                disabled={!offline.online || bookmark.extraction_status === "pending"}
                onClick={() => void update("retry")}
              >
                <RefreshCw /> retry reader
              </button>
            )}
            <button disabled={!offline.online} onClick={onDelete}>
              <Trash2 /> delete
            </button>
          </div>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

export function Library() {
  const { client } = useAuth();
  const offline = useOffline();
  const [params, setParams] = useSearchParams();
  const [bookmarks, setBookmarks] = useState<LibraryBookmark[]>([]);
  const [readable, setReadable] = useState(new Set<string>());
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState<Bookmark | null>(null);
  const [sharing, setSharing] = useState<LibraryBookmark | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const activeTab = tabs.find((tab) => tab === params.get("tab")) ?? "all";
  const query = params.get("q") ?? "";
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? bookmarks.filter((b) => [b.title, b.url, b.site_name].join(" ").toLowerCase().includes(needle))
    : bookmarks;
  const filtered = activeTab === "all" ? matches : matches.filter((b) => b.bucket === activeTab);
  const pending = loading || !offline.initialized;
  const preparing = bookmarks.some((item) => item.extraction_status === "pending");
  useEffect(() => {
    if (!preparing || !offline.online) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void offline.refresh();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [preparing, offline.online, offline.refresh]);
  const { key } = useLocation();
  useLayoutEffect(() => {
    if (!loading && lastListPosition?.key === key) {
      window.scrollTo(0, lastListPosition.top);
      lastListPosition = undefined;
    }
  }, [loading, key]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      offline.manager.getBookmarks(),
      offline.online ? new Set<string>() : getOfflineReadableBookmarkIds(),
    ])
      .then(([items, ids]) => {
        if (!active) return;
        setBookmarks(items);
        setReadable(ids);
        setError("");
      })
      .catch(() => {
        if (active) setError("couldn’t load your list");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [offline.manager, offline.online, offline.syncVersion]);

  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (
        event.key !== "/" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        document.querySelector("dialog[open]") ||
        event.target instanceof HTMLInputElement
      )
        return;
      event.preventDefault();
      setSearchOpen(true);
      requestAnimationFrame(() => search.current?.focus());
    }
    document.addEventListener("keydown", focusSearch);
    return () => document.removeEventListener("keydown", focusSearch);
  }, []);

  function setQuery(value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set("q", value);
    else next.delete("q");
    setParams(next, { replace: true });
  }

  async function confirmDelete() {
    if (!deleting || deleteBusy) return;
    if (!offline.online) {
      setDeleteError("deleting requires a connection");
      return;
    }
    setDeleteBusy(true);
    try {
      await client.deleteBookmarkByUrl(deleting.url);
      setBookmarks((items) => items.filter((item) => item.id !== deleting.id));
      setDeleting(null);
      await offline.refresh(true);
    } catch (caught) {
      setDeleteError(formatError(caught, "delete failed"));
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="page">
      <PageHeader />
      <main>
        <div className={`toolbar${searchOpen || query ? " searching" : ""}`}>
          <nav aria-label="bookmark filters" className="list-tabs">
            {tabs.map((tab) => {
              const next = new URLSearchParams(params);
              if (tab === "all") next.delete("tab");
              else next.set("tab", tab);
              const count =
                tab === "all" ? matches.length : matches.filter((b) => b.bucket === tab).length;
              return (
                <Link
                  key={tab}
                  aria-current={activeTab === tab ? "page" : undefined}
                  className="list-tab"
                  to={{ pathname: "/", search: next.toString() }}
                >
                  {tab}
                  <span>{count}</span>
                </Link>
              );
            })}
          </nav>
          <button
            aria-label="open search"
            className="icon-action search-toggle"
            onClick={() => {
              setSearchOpen(true);
              requestAnimationFrame(() => search.current?.focus());
            }}
          >
            <Search size={17} />
          </button>
          <label className="search-field">
            <Search aria-hidden="true" size={16} />
            <input
              ref={search}
              aria-label="search"
              placeholder="search"
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setQuery("");
                  setSearchOpen(false);
                  search.current?.blur();
                }
              }}
            />
            {query || searchOpen ? (
              <button
                className="icon-action"
                aria-label="clear search"
                onClick={() => {
                  setQuery("");
                  setSearchOpen(false);
                }}
              >
                <X size={15} />
              </button>
            ) : (
              <kbd>/</kbd>
            )}
          </label>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <section aria-busy={pending} aria-label="bookmarks">
          {filtered.map((bookmark) => (
            <BookmarkRow
              key={bookmark.id}
              bookmark={bookmark}
              available={readable.has(bookmark.id)}
              onDelete={() => {
                setDeleteError(null);
                setDeleting(bookmark);
              }}
              onShare={() => setSharing(bookmark)}
            />
          ))}
          {!error && filtered.length === 0 && (
            <div className="empty" role="status">
              {pending ? (
                "loading…"
              ) : needle ? (
                <>
                  no matches{" "}
                  <button className="text-action" onClick={() => setQuery("")}>
                    clear search
                  </button>
                </>
              ) : (
                <>
                  no {activeTab === "videos" ? "videos" : "links"} yet{" "}
                  {offline.online && (
                    <Link className="text-action" to="/add">
                      add a url
                    </Link>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      </main>
      {deleting && (
        <DeleteConfirmation
          bookmark={deleting}
          busy={deleteBusy}
          error={deleteError}
          onCancel={() => setDeleting(null)}
          onConfirm={() => void confirmDelete()}
        />
      )}
      {sharing && (
        <ShareDialog
          articleId={sharing.articleId}
          bookmark={sharing}
          onClose={() => setSharing(null)}
        />
      )}
    </div>
  );
}

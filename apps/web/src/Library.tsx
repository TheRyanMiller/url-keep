import {
  ARTICLE_TITLE_MAX_CHARS,
  classifyBookmarkUrl,
  toReadableBookmarkUrl,
  xHasCopy,
  type Bookmark,
} from "@url-keep/shared";
import {
  ArrowUpRight,
  BookOpen,
  CircleCheck,
  CloudCheck,
  Download,
  Ellipsis,
  Globe,
  Link2,
  Link2Off,
  PencilLine,
  RefreshCw,
  Search,
  Share2,
  SquarePlay,
  Trash2,
  X,
} from "lucide-react";
import { Fragment, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useListeningProgress, useNowPlaying, type NowPlaying } from "./audio/now-playing";
import { useVideos } from "./video/context";
import { formatTime } from "./video/progress";
import { resolveBookmarkDestination } from "./bookmark-destination";
import { haptic } from "./haptics";
import type { LibraryBookmark, LocalLibrary, PendingChange } from "./offline/db";
import { libraryRows, searchRows, shelf, xLabel, XMark, type LibraryRow } from "./x/library";
import { readProgress } from "./reading-position";
import { useTransitionHold } from "./screen-transition";
import { SaveDialog, sharedUrl } from "./SaveDialog";
import { useAuth, useOffline } from "./session";
import { useSharing } from "./share";
import { useTheme } from "./theme";
import { toast } from "./toast";
import {
  Bars,
  Dialog,
  PageHeader,
  dateGroup,
  estimateReadMinutes,
  formatDate,
  formatError,
  getDomain,
  moveMenuFocus,
  useDismiss,
} from "./ui";

// Rows render in pages so a library of thousands stays quick to open and search.
const PAGE_SIZE = 80;
let lastListPosition: { key: string; top: number; count: number } | undefined;
const savedDate = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric" });
const tabs = ["all", "reading", "videos", "x", "downloaded"] as const;
const bucketIcons = { reading: BookOpen, videos: SquarePlay, x: XMark, downloaded: CloudCheck };
const sources = {
  web: "web",
  mobile_web: "mobile web",
  extension: "browser extension",
  ios_share: "iPhone",
};

type LibraryLocationState = { modal?: boolean; url?: string } | null;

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
  onConfirm: (ids: string[]) => void;
}) {
  const saves = (bookmark as LibraryRow).saves ?? [];
  const [choice, setChoice] = useState(bookmark.id);
  const multiple = saves.length > 1;
  return (
    <Dialog busy={busy} dismissable={false} onClose={onCancel} title={multiple ? "remove saved posts?" : "delete bookmark?"}>
      <p>&ldquo;{bookmark.title}&rdquo;</p>
      {bookmark.share_url && <p>The public link will stop working once this device syncs.</p>}
      {multiple && <label className="field"><span>remove</span>
        <select value={choice} onChange={e => setChoice(e.target.value)} disabled={busy}>
          {saves.map((item, index) => (
            <option key={item.id} value={item.id}>
              {item.x?.post_number ? "Post " + item.x.post_number + " of " + item.x.count : "Save " + (index + 1)}
              {" · "}{formatDate(item.created_at)}
              {index === 0 ? " · latest" : ""}
            </option>
          ))}
          <option value="all">all {saves.length} saves in this thread</option>
        </select>
      </label>}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="dialog-actions">
        <button
          className="button button-secondary"
          data-autofocus
          disabled={busy}
          onClick={onCancel}
          type="button"
        >
          cancel
        </button>
        <button className="button button-danger" disabled={busy} onClick={() => onConfirm(choice === "all" ? saves.map(s => s.id) : [choice])} type="button">
          {busy ? "deleting…" : "delete"}
        </button>
      </div>
    </Dialog>
  );
}

function RenameDialog({ bookmark, onClose }: { bookmark: Bookmark; onClose: () => void }) {
  const offline = useOffline();
  const [title, setTitle] = useState(bookmark.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const next = title.trim().replace(/\s+/g, " ");

  async function save() {
    if (busy || !next) return;
    if (next === bookmark.title) {
      onClose();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await offline.manager.queue([{ kind: "rename", id: bookmark.id, original: bookmark.title, title: next }]);
      if (offline.online) void offline.refresh(true);
      toast("title updated");
      onClose();
    } catch (caught) {
      haptic("error");
      setError(formatError(caught, "couldn’t update the title"));
      setBusy(false);
    }
  }

  return (
    <Dialog busy={busy} onClose={onClose} placement="top" title="edit title">
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>title</span>
          <textarea
            data-autofocus
            disabled={busy}
            maxLength={ARTICLE_TITLE_MAX_CHARS}
            onChange={(event) => setTitle(event.target.value)}
            onFocus={(event) => {
              const end = event.currentTarget.value.length;
              event.currentTarget.setSelectionRange(end, end);
            }}
            onKeyDown={(event) => {
              // A title is one line, so Return saves.
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void save();
              }
            }}
            required
            rows={3}
            value={title}
          />
        </label>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button className="button button-secondary" disabled={busy} onClick={onClose} type="button">
            cancel
          </button>
          <button className="button" disabled={busy || !next} type="submit">
            {busy ? "saving…" : "save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Work under way shows as a spinner. Its words are kept for whoever cannot see it. */
function Working({ label }: { label: string }) {
  return <span aria-label={label} className="spinner" role="img" title={label} />;
}

/** The source line of the save that is in the player, and how far through it is. */
function Listening({ live }: { live: NowPlaying }) {
  const { time, duration } = useListeningProgress();
  const left = Math.max(1, Math.ceil((duration - time) / 60));
  return (
    <>
      <span className="meta-lead">
        <Bars moving={live.playing} />
        {live.playing ? "playing" : "paused"}
      </span>
      {duration > 0 && <span>{left} min left</span>}
    </>
  );
}

function ListeningProgress() {
  const { time, duration } = useListeningProgress();
  return duration > 0 ? <RowProgress fraction={time / duration} /> : null;
}

function RowProgress({ fraction }: { fraction: number }) {
  const width = Math.min(100, Math.max(0, fraction * 100));
  return <i aria-hidden="true" className="row-progress" style={{ width: `${width}%` }} />;
}

function BookmarkRow({
  bookmark,
  compact,
  available,
  queued,
  progress,
  finished,
  live,
  onRemember,
  onDelete,
  onRename,
  sharing,
}: {
  bookmark: LibraryRow;
  compact: boolean;
  available: boolean;
  queued: boolean;
  progress?: number;
  finished: boolean;
  /** Set when this save is the one in the player. */
  live: NowPlaying | null;
  onRemember: () => void;
  onDelete: () => void;
  onRename: () => void;
  sharing: ReturnType<typeof useSharing>;
}) {
  const auth = useAuth();
  const offline = useOffline();
  const location = useLocation();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const [focusMenu, setFocusMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failedImage, setFailedImage] = useState<string>();
  const { history } = useVideos();
  const video = bookmark.bucket === "videos";
  const watch = history.get(bookmark.id);
  const destination = resolveBookmarkDestination(bookmark, offline.online, available, auth.instance.capabilities.x_threads);
  const reader = destination.kind === "reader";
  const canRetry =
    classifyBookmarkUrl(bookmark.normalized_url).autoExtract &&
    bookmark.extraction_status !== "complete";
  const x = bookmark.x;
  const copy = xHasCopy(x) ? x?.version : bookmark.extraction_status === "complete" ? bookmark.articleId : null;
  const minutes = estimateReadMinutes(bookmark.wordCount);
  const timed = reader && !bookmark.preview && bookmark.wordCount > 0;
  const read = video ? watch.watched : timed && finished && !progress;
  const watching = video && !watch.watched && watch.duration > 0 && watch.position > 0;
  const date = new Date(bookmark.created_at);
  const saved =
    "saved " +
    (Number.isFinite(date.getTime()) ? savedDate.format(date) : "") +
    " via " +
    sources[bookmark.saved_via];

  useDismiss(open, menu, (reason) => {
    setOpen(false);
    if (reason === "escape") trigger.current?.focus();
  });

  useEffect(() => {
    if (open && focusMenu) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open, focusMenu]);

  async function retry() {
    if (busy || !offline.online) return;
    setBusy(true);
    try {
      await auth.client.extractBookmark(bookmark.id);
      await offline.refresh(true);
    } catch (caught) {
      toast.error(formatError(caught, "couldn’t retry the reader copy"));
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    setBusy(true);
    try {
      await offline.manager.requestDownload(bookmark.id, offline.online);
      toast(offline.online ? "queued for download" : "will download when online");
    } catch {
      toast.error("Couldn’t queue this download");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <>
      <span className="bookmark-copy">
        <span className="bookmark-meta" title={saved}>
          {live ? (
            <Listening live={live} />
          ) : (
            <>
              {x ? (
                <>
                  <span className="meta-lead">
                    <XMark aria-label="X" role="img" size={10.5} />
                    {x.handle ? (
                      "@" + x.handle
                    ) : x.status === "loading" && !x.version ? (
                      <Working label="loading…" />
                    ) : (
                      xLabel(x)
                    )}
                  </span>
                  {x.handle &&
                    (x.status === "loading" && !x.version ? (
                      <Working label="loading…" />
                    ) : (
                      <span>{xLabel(x)}</span>
                    ))}
                  {x.partial && <span>partial</span>}
                  {x.version && x.status === "loading" && <Working label="checking…" />}
                </>
              ) : (
                <span className="meta-lead">
                  {video && <SquarePlay aria-label="video" role="img" size={12.5} strokeWidth={2} />}
                  {(video && bookmark.site_name) || getDomain(bookmark.url).replace(/^www\./, "")}
                </span>
              )}
              {bookmark.video?.provider === "youtube" && bookmark.site_name && <span>YouTube</span>}
              {timed && (
                <span>
                  {progress
                    ? `${Math.max(1, Math.ceil(minutes * (1 - progress)))} min left`
                    : read
                      ? "read"
                      : `${minutes} min`}
                </span>
              )}
              {bookmark.preview && (
                <span title="only the part before a paywall or sign-up may have been saved">
                  possible preview
                </span>
              )}
              {video && watch.watched ? (
                <span>watched</span>
              ) : video && watch.duration > 0 ? (
                <span>
                  {watch.position > 0
                    ? formatTime(Math.max(0, watch.duration - watch.position)) + " left"
                    : formatTime(watch.duration)}
                </span>
              ) : null}
              {canRetry &&
                offline.online &&
                (busy ? (
                  <Working label="retrying…" />
                ) : bookmark.extraction_status === "pending" ? (
                  <Working label="preparing reader…" />
                ) : (
                  <span>link only</span>
                ))}
              {destination.kind === "unavailable" && (
                copy ? (
                  <span className="meta-mark" title={queued ? "download queued" : "download when online"}>
                    <Download aria-hidden="true" size={13} />
                    {queued ? "queued" : "download when online"}
                  </span>
                ) : <span>online only</span>
              )}
              {bookmark.share_url && (
                <span className="meta-mark" title="reader view is shared">
                  <Globe aria-label="reader view is shared" size={12} />
                </span>
              )}
              {available && (
                <span className="meta-mark" title="available offline">
                  <CloudCheck aria-label="available offline" size={13} />
                </span>
              )}
            </>
          )}
        </span>
        <span className="bookmark-title">
          {bookmark.title}
          {destination.kind === "source" && <ArrowUpRight aria-label="opens original" size={14} />}
        </span>
        <time className="visually-hidden" dateTime={bookmark.created_at}>
          {formatDate(bookmark.created_at)}
        </time>
      </span>
      {!compact && bookmark.image_url && bookmark.image_url !== failedImage && (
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
    <article
      className={`bookmark-row${compact ? " compact" : ""}${x ? " x-row" : ""}${read && !live ? " is-read" : ""}${live ? " is-live" : ""}`}
    >
      {reader || destination.kind === "watch" || destination.kind === "x" ? (
        <Link
          className="bookmark-link"
          to={destination.href}
          state={{ from: "/" + location.search }}
          onClick={onRemember}
        >
          {content}
        </Link>
      ) : destination.kind === "source" ? (
        <a className="bookmark-link" href={destination.href} target="_blank" rel="noopener noreferrer">
          {content}
        </a>
      ) : copy ? (
        <button
          className="bookmark-link"
          type="button"
          aria-label={queued ? `Download queued for ${bookmark.title}` : `Download ${bookmark.title} when online`}
          disabled={busy || queued}
          onClick={() => void download()}
        >
          {content}
        </button>
      ) : (
        <span className="bookmark-link is-disabled" aria-disabled="true">
          {content}
        </span>
      )}
      <div ref={menu} className="row-menu">
        <button
          ref={trigger}
          className="icon-button"
          aria-label={`options for ${bookmark.title}`}
          aria-expanded={open}
          aria-haspopup="menu"
          data-haptic="light"
          disabled={busy}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setAbove(window.innerHeight - rect.bottom < 260 && rect.top > 260);
            // A click without pointer detail came from the keyboard.
            setFocusMenu(event.detail === 0);
            setOpen(!open);
          }}
          type="button"
        >
          <Ellipsis aria-hidden="true" size={19} />
        </button>
        {open && (
          <div
            role="menu"
            aria-label="bookmark actions"
            className={`menu${above ? " above" : ""}`}
            onClick={(event) => {
              if (!(event.target as Element).closest("dialog")) setOpen(false);
            }}
            onKeyDown={moveMenuFocus}
          >
            {video && (
              <button className="menu-item" role="menuitem" type="button"
                onClick={() => history.set(bookmark.id, 0, watch.duration, !watch.watched)}>
                <CircleCheck aria-hidden="true" /> {watch.watched ? "mark unwatched" : "mark watched"}
              </button>
            )}
            {x && destination.kind === "x" && x.count > 1 && (
              <Link className="menu-item" role="menuitem" to={destination.href + "#post-" + x.post_id}
                state={{ from: "/" + location.search }} onClick={onRemember}>
                <BookOpen aria-hidden="true" /> {x.post_number ? "jump to post " + x.post_number : "jump to saved post"}
              </Link>
            )}
            {(reader || video || x) && offline.online && (
              <a
                className="menu-item"
                href={toReadableBookmarkUrl(bookmark.url)}
                rel="noopener noreferrer"
                role="menuitem"
                target="_blank"
              >
                <ArrowUpRight aria-hidden="true" /> open original
              </a>
            )}
            {copy && !available && (
              <button className="menu-item" role="menuitem" type="button" disabled={queued && !offline.online}
                onClick={() => void download()}>
                <Download aria-hidden="true" /> {offline.online ? "download" : queued ? "download queued" : "download when online"}
              </button>
            )}
            {sharing.canShareReaderView(bookmark) && (
              <button
                className="menu-item"
                disabled={sharing.busy}
                onClick={() => sharing.shareReaderView(bookmark)}
                role="menuitem"
                type="button"
              >
                <Share2 aria-hidden="true" /> share reader view
              </button>
            )}
            <button
              className="menu-item"
              onClick={() => sharing.shareOriginal(bookmark)}
              role="menuitem"
              type="button"
            >
              <Link2 aria-hidden="true" /> share original link
            </button>
            {bookmark.share_url && (
              <button
                className="menu-item"
                disabled={!offline.online || sharing.busy}
                onClick={() => void sharing.stopSharing(bookmark)}
                role="menuitem"
                type="button"
              >
                <Link2Off aria-hidden="true" /> stop sharing
              </button>
            )}
            <button
              className="menu-item"
              onClick={onRename}
              role="menuitem"
              type="button"
            >
              <PencilLine aria-hidden="true" /> edit title
            </button>
            {canRetry && (
              <button
                className="menu-item"
                disabled={!offline.online || bookmark.extraction_status === "pending"}
                onClick={() => void retry()}
                role="menuitem"
                type="button"
              >
                <RefreshCw aria-hidden="true" /> retry reader
              </button>
            )}
            <div className="menu-separator" role="separator" />
            <button
              className="menu-item"
              data-haptic="warning"
              onClick={onDelete}
              role="menuitem"
              type="button"
            >
              <Trash2 aria-hidden="true" /> {(bookmark.saves?.length ?? 0) > 1 ? "manage saves" : "delete"}
            </button>
          </div>
        )}
      </div>
      {live ? (
        <ListeningProgress />
      ) : timed && progress ? (
        <RowProgress fraction={progress} />
      ) : watching ? (
        <RowProgress fraction={watch.position / watch.duration} />
      ) : null}
    </article>
  );
}

function Waiting({ changes }: { changes: PendingChange[] }) {
  const { manager } = useOffline();
  const navigate = useNavigate();
  if (!changes.length) return null;
  const failed = changes.filter(change => change.problem).length;
  return (
    <details className="waiting-changes" open={failed > 0 || undefined}>
      <summary>
        {failed ? failed + " couldn’t sync" : changes.length + " waiting to send"}
      </summary>
      {changes.map(change => (
        <div key={change.key}>
          <span>{change.kind === "save" ? change.input.url : change.kind === "rename"
            ? "Rename to “" + change.title + "”" : "Delete “" + change.original + "”"}</span>
          {change.problem && <>
            <p role="alert">{change.problem}</p>
            {change.kind === "save" && (
              <button className="text-action" type="button"
                onClick={() => navigate("/add", { state: { modal: true, url: change.input.url } })}>
                edit link
              </button>
            )}
            <button className="text-action" type="button"
              onClick={() => void manager.dismiss(change.key!).catch(() => toast.error("Couldn’t dismiss this change"))}>
              dismiss
            </button>
          </>}
        </div>
      ))}
    </details>
  );
}

export function Library() {
  const { compact } = useTheme();
  const nowPlaying = useNowPlaying();
  const { history, version: watchVersion } = useVideos();
  const offline = useOffline();
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [remembered] = useState(() => offline.manager.peekLibrary());
  const [bookmarks, setBookmarks] = useState<LibraryBookmark[]>(remembered?.items ?? []);
  const [changes, setChanges] = useState<PendingChange[]>(remembered?.pending ?? []);
  const [requests, setRequests] = useState(() => new Set(remembered?.state?.requested));
  const [partialList, setPartialList] = useState(!!remembered?.state?.initial);
  const [readable, setReadable] = useState(remembered?.ids ?? new Set<string>());
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!remembered);
  useTransitionHold(loading && !bookmarks.length);
  const [deleting, setDeleting] = useState<Bookmark | null>(null);
  const [renaming, setRenaming] = useState<Bookmark | null>(null);
  const sharing = useSharing();
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const sentinel = useRef<HTMLButtonElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const state = location.state as LibraryLocationState;
  const shared = location.pathname === "/save";
  const composing = shared || location.pathname === "/add";
  const activeTab = tabs.find((tab) => tab === params.get("tab")) ?? "all";
  const query = shared ? "" : (params.get("q") ?? "");
  const needle = useDeferredValue(query.trim().toLowerCase());
  const rows = useMemo(() => libraryRows(bookmarks), [bookmarks]);
  const matches = useMemo(() => searchRows(rows, needle), [rows, needle]);
  const totals = useMemo(() => {
    const counts = { all: matches.length, reading: 0, videos: 0, x: 0, downloaded: 0 };
    for (const row of matches) {
      counts[shelf(row)]++;
      if (readable.has(row.id)) counts.downloaded++;
    }
    return counts;
  }, [matches, readable]);
  const videoFilter = activeTab === "videos" ? params.get("show") ?? "all" : "all";
  // Download progress and player updates can arrive several times per second. A filter
  // only needs to run again when its rows or its own selection criteria change.
  const downloaded = activeTab === "downloaded" ? readable : undefined;
  const filtered = useMemo(() => {
    if (activeTab === "all") return matches;
    return matches.filter((b) => {
      if (downloaded) return downloaded.has(b.id);
      if (shelf(b) !== activeTab) return false;
      switch (videoFilter) {
        case "watched": return history.get(b.id).watched;
        case "unwatched": return !history.get(b.id).watched;
        case "in progress": return history.get(b.id).position > 0;
        default: return true;
      }
    });
  }, [activeTab, matches, downloaded, videoFilter, history, activeTab === "videos" && watchVersion]);
  const showVideoFilter = useMemo(() => activeTab === "videos" && (videoFilter !== "all" ||
    matches.some(item => {
      if (item.bucket !== "videos") return false;
      const state = history.get(item.id);
      return state.sequence || state.watched || state.position;
    })), [activeTab, matches, videoFilter, history, watchVersion]);
  const pending = loading || !offline.initialized;
  // A playable video gets its title and channel from the provider shortly after it is saved.
  const pollUntil = useMemo(() => {
    let until = 0;
    for (const item of bookmarks) {
      if (item.x?.status === "loading" || item.extraction_status === "pending") return Infinity;
      if (item.video && item.video.provider !== "file" && !item.site_name)
        until = Math.max(until, Date.parse(item.created_at) + 60000 || 0);
    }
    return until;
  }, [bookmarks]);
  const [{ positions, finished }] = useState(readProgress);

  // The page count belongs to one view of the list and starts over when it changes.
  const view = activeTab + "\n" + videoFilter + "\n" + needle;
  const [page, setPage] = useState(() => ({
    view,
    count: lastListPosition?.key === location.key ? lastListPosition.count : PAGE_SIZE,
  }));
  const count = page.view === view ? page.count : PAGE_SIZE;
  const shown = filtered.slice(0, count);

  useEffect(() => {
    const element = sentinel.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setPage({ view, count: count + PAGE_SIZE });
        }
      },
      { rootMargin: "800px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [view, count, filtered.length > count]);

  useEffect(() => {
    if (pollUntil <= Date.now() || !offline.online) return;
    const timer = window.setInterval(() => {
      if (Date.now() >= pollUntil) window.clearInterval(timer);
      else if (document.visibilityState === "visible") void offline.refresh();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [pollUntil, offline.online, offline.refresh]);

  useLayoutEffect(() => {
    if (!loading && lastListPosition?.key === location.key) {
      window.scrollTo(0, lastListPosition.top);
      lastListPosition = undefined;
    }
  }, [loading, location.key]);

  useEffect(() => {
    let active = true;
    function show(local: LocalLibrary) {
      if (!active) return;
      setBookmarks(local.items);
      setReadable(local.ids);
      setChanges(local.pending);
      setRequests(new Set(local.state?.requested));
      setPartialList(!!local.state?.initial);
      setError("");
    }
    void offline.manager.getLibrary(loading ? show : undefined)
      .then(show)
      .catch(() => {
        if (active) setError("couldn’t load your list");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [offline.manager, offline.syncVersion]);

  useEffect(() => {
    let active = true;
    let timer = 0;
    const downloaded = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        void offline.manager.getLibrary()
          .then(local => { if (active) setReadable(new Set(local.ids)); }).catch(() => {});
      }, 150);
    };
    window.addEventListener("url-keep:copy-ready", downloaded);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("url-keep:copy-ready", downloaded);
    };
  }, [offline.manager]);

  useEffect(() => {
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

    function focusSearch(event: KeyboardEvent) {
      if (
        event.key !== "/" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        document.querySelector("dialog[open]") ||
        typing(event.target)
      )
        return;
      event.preventDefault();
      setSearchOpen(true);
      requestAnimationFrame(() => search.current?.focus());
    }

    // Pasting a link anywhere on the list starts a save.
    function pasteLink(event: ClipboardEvent) {
      if (document.querySelector("dialog[open]") || typing(event.target)) return;
      const url = sharedUrl(new URLSearchParams({ text: event.clipboardData?.getData("text") ?? "" }));
      if (!url) return;
      event.preventDefault();
      navigate({ pathname: "/add", search: location.search }, { state: { modal: true, url } });
    }

    document.addEventListener("keydown", focusSearch);
    document.addEventListener("paste", pasteLink);
    return () => {
      document.removeEventListener("keydown", focusSearch);
      document.removeEventListener("paste", pasteLink);
    };
  }, [navigate, location.search]);

  function setQuery(value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set("q", value);
    else next.delete("q");
    setParams(next, { replace: true });
  }

  function closeSearch() {
    setQuery("");
    setSearchOpen(false);
  }

  function closeCompose() {
    if (state?.modal) navigate(-1);
    else navigate("/", { replace: true });
  }

  async function confirmDelete(ids: string[]) {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    try {
      const selected = new Set(ids);
      await offline.manager.queue(bookmarks.filter(item => selected.has(item.id)).map(item => ({
        kind: "delete", id: item.id, original: item.title, articleId: item.articleId,
      })));
      setDeleting(null);
      toast(offline.online ? "deleted" : "removed here · will delete when online");
      if (offline.online) void offline.refresh(true);
    } catch (caught) {
      haptic("error");
      setDeleteError(formatError(caught, "delete failed"));
    } finally {
      setDeleteBusy(false);
    }
  }

  const today = new Date();
  let group = "";

  return (
    <div className="page">
      <PageHeader
        actions={
          searchOpen || query ? null : (
            <button
              aria-label="open search"
              className="icon-button search-toggle"
              onClick={() => {
                setSearchOpen(true);
                requestAnimationFrame(() => search.current?.focus());
              }}
              title="Search"
              type="button"
            >
              <Search aria-hidden="true" size={20} strokeWidth={1.75} />
            </button>
          )
        }
      />
      <main>
        <div className={`toolbar${searchOpen || query ? " searching" : ""}`}>
          <nav aria-label="bookmark filters" className="chips">
            {tabs.map((tab) => {
              const Icon = tab === "all" ? null : bucketIcons[tab];
              const next = new URLSearchParams(shared ? undefined : params);
              next.delete("show");
              if (tab === "all") next.delete("tab");
              else next.set("tab", tab);
              const total = loading ? "…" : totals[tab];
              return (
                <Link
                  key={tab}
                  aria-current={activeTab === tab ? "page" : undefined}
                  aria-label={`${tab === "x" ? "X posts and threads" : tab}, ${total}`}
                  className="chip"
                  data-haptic="selection"
                  title={tab === "x" ? "X posts, threads and articles" : Icon ? tab : undefined}
                  to={{ pathname: "/", search: next.toString() }}
                >
                  {Icon ? <Icon aria-hidden="true" size={tab === "x" ? 13 : 16} /> : tab}
                  <span className="chip-count">{total}</span>
                </Link>
              );
            })}
          </nav>
          <div className="search-field">
            <Search aria-hidden="true" size={15} />
            <input
              ref={search}
              aria-label="search"
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              enterKeyHint="search"
              placeholder="search"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  closeSearch();
                  search.current?.blur();
                } else if (event.key === "Enter") {
                  // Dismiss the on-screen keyboard to reveal the results.
                  search.current?.blur();
                }
              }}
            />
            {query || searchOpen ? (
              <button
                aria-label="clear search"
                className="icon-button"
                onClick={closeSearch}
                type="button"
              >
                <X aria-hidden="true" size={15} />
              </button>
            ) : (
              <kbd>/</kbd>
            )}
          </div>
        </div>
        {showVideoFilter && (
          <div aria-label="filter videos" className="video-filter" role="group">
            {["all", "unwatched", "in progress", "watched"].map((choice) => (
              <button
                key={choice}
                aria-label={choice === "all" ? "all videos" : choice}
                aria-pressed={videoFilter === choice}
                className="video-filter-choice"
                data-haptic="selection"
                onClick={() => {
                  const next = new URLSearchParams(params);
                  if (choice === "all") next.delete("show");
                  else next.set("show", choice);
                  setParams(next, { replace: true });
                }}
                type="button"
              >
                {choice}
              </button>
            ))}
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <Waiting changes={changes} />
        {partialList && (
          <p className="muted" role="status">
            {offline.online ? "Loading older saves…" : "Reconnect to finish downloading older saves."}
          </p>
        )}
        <section aria-busy={pending} aria-label="bookmarks">
          {shown.map((bookmark) => {
            // The list is already newest first, so a new heading starts wherever the label changes.
            const label = dateGroup(bookmark.created_at, today);
            const heading = label === group ? null : <h2 className="group-label">{label}</h2>;
            group = label;
            return (
              <Fragment key={bookmark.id}>
                {heading}
                <BookmarkRow
                  bookmark={bookmark}
                  compact={compact}
                  available={readable.has(bookmark.id)}
                  queued={requests.has(bookmark.id)}
                  progress={bookmark.articleId ? positions[bookmark.articleId] : undefined}
                  finished={bookmark.articleId ? finished.has(bookmark.articleId) : false}
                  live={nowPlaying?.bookmarkId === bookmark.id ? nowPlaying : null}
                  onRemember={() => {
                    lastListPosition = { key: location.key, top: window.scrollY, count };
                  }}
                  onDelete={() => {
                    setDeleteError(null);
                    setDeleting(bookmark);
                  }}
                  onRename={() => setRenaming(bookmark)}
                  sharing={sharing}
                />
              </Fragment>
            );
          })}
          {filtered.length > count && (
            <button
              className="text-action"
              onClick={() => setPage({ view, count: count + PAGE_SIZE })}
              ref={sentinel}
              type="button"
            >
              show more
            </button>
          )}
          {!error && filtered.length === 0 && (
            <div className="empty" role="status">
              {pending ? (
                <p className="shown-if-slow">loading…</p>
              ) : needle ? (
                <>
                  <p>no matches for &ldquo;{query.trim()}&rdquo;</p>
                  <button className="text-action" onClick={closeSearch} type="button">
                    clear search
                  </button>
                </>
              ) : videoFilter !== "all" ? (
                <p>no videos in this view</p>
              ) : bookmarks.length > 0 ? (
                activeTab === "downloaded" ? (
                  <p>No downloads yet. Open an article online or choose download from its menu.</p>
                ) : <p>no {activeTab === "x" ? "X posts, threads or articles" : activeTab === "videos" ? "videos" : "links"} here yet</p>
              ) : (
                <>
                  <p>nothing saved yet</p>
                  {changes.length === 0 && (
                    <p>
                      <Link
                        className="text-action"
                        state={{ modal: true }}
                        to={"/add" + location.search}
                      >
                        add a url
                      </Link>{" "}
                      or{" "}
                      <Link className="text-action" to="/settings">
                        save from your phone or browser
                      </Link>
                    </p>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      </main>
      {composing && (
        <SaveDialog
          key={location.key}
          initialTitle={shared ? params.get("title") : null}
          initialUrl={shared ? sharedUrl(params) : (state?.url ?? "")}
          onClose={closeCompose}
          shared={shared}
        />
      )}
      {deleting && (
        <DeleteConfirmation
          bookmark={deleting}
          busy={deleteBusy}
          error={deleteError}
          onCancel={() => setDeleting(null)}
          onConfirm={ids => void confirmDelete(ids)}
        />
      )}
      {renaming && <RenameDialog bookmark={renaming} onClose={() => setRenaming(null)} />}
      {sharing.confirmation}
    </div>
  );
}

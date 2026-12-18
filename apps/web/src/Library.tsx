import {
  ARTICLE_TITLE_MAX_CHARS,
  classifyBookmarkUrl,
  toReadableBookmarkUrl,
  xHasCopy,
  type Bookmark,
} from "@url-keep/shared";
import {
  ArrowLeft,
  ArrowUpFromLine,
  ArrowUpRight,
  Bookmark as BookmarkIcon,
  BookOpen,
  Circle,
  CircleCheck,
  CloudCheck,
  Download,
  Ellipsis,
  Globe,
  Link2,
  Link2Off,
  PencilLine,
  Plus,
  RefreshCw,
  Search,
  SearchX,
  Settings,
  Share2,
  Smartphone,
  SquarePlay,
  Trash2,
  X,
} from "lucide-react";
import { Fragment, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useListeningProgress, useNowPlaying, type NowPlaying } from "./audio/now-playing";
import { useVideos } from "./video/context";
import { formatTime } from "./video/progress";
import { resolveBookmarkDestination } from "./bookmark-destination";
import { haptic } from "./haptics";
import type { LibraryBookmark, LocalLibrary, PendingChange } from "./offline/db";
import type { SyncManager } from "./offline/sync";
import { libraryRows, searchRows, shelf, xLabel, XMark, type LibraryRow } from "./x/library";
import { readProgress, setArticleRead } from "./reading-position";
import { useTransitionHold } from "./screen-transition";
import { SaveDialog, sharedUrl } from "./SaveDialog";
import { useAuth, useOffline } from "./session";
import { useSharing } from "./share";
import { useTheme } from "./theme";
import { toast } from "./toast";
import {
  Bars,
  BrandLogo,
  Dialog,
  OfflineIndicator,
  StandaloneControls,
  dateGroup,
  estimateReadMinutes,
  formatDate,
  formatError,
  getDomain,
  selectWithArrows,
  useMenu,
  useSelectionMark,
} from "./ui";

// Rows render in pages so a library of thousands stays quick to open and search.
const PAGE_SIZE = 80;
const videoFilters = ["all", "unwatched", "in progress", "watched"];
const readingFilters = ["all", "unread", "in progress", "read"];
const compactCount = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

type LibraryPlace = {
  key: string;
  count: number;
  top: number;
  anchor?: string;
  offset?: number;
  focus?: { id?: string; index: number };
};
const libraryPlaces = new WeakMap<SyncManager, LibraryPlace>();

// Remember the row under the toolbar, even when leaving via the mini player.
// A pixel offset alone loses the reader's place if list density changes in Settings.
function currentLibraryPlace(page: Pick<LibraryPlace, "key" | "count">): LibraryPlace {
  const header = document.querySelector(".library-header")?.getBoundingClientRect().bottom ?? 0;
  const rows = Array.from(document.querySelectorAll<HTMLElement>(".bookmark-row"));
  const focused = document.activeElement?.closest<HTMLElement>(".bookmark-row");
  // Hit testing is unavailable while a view transition is taking its snapshots.
  const row = window.scrollY > 0
    ? rows.find(item => item.getBoundingClientRect().top >= Math.max(0, header) - 1)
    : undefined;
  return {
    ...page,
    top: window.scrollY,
    anchor: row?.dataset.bookmark,
    offset: row?.getBoundingClientRect().top,
    focus: focused ? { id: focused.dataset.bookmark, index: rows.indexOf(focused) } : undefined,
  };
}

function focusLibraryItem(row?: HTMLElement, menu = false) {
  const selector = menu ? ".row-menu > button" : "a.bookmark-link, button.bookmark-link:enabled, .row-menu > button";
  const target = row?.querySelector<HTMLElement>(selector)
    ?? document.querySelector<HTMLElement>('.progress-filter [aria-pressed="true"]')
    ?? document.querySelector<HTMLElement>('.chip[aria-current], .empty .button');
  target?.focus({ preventScroll: true });
}

// Marking a row read or watched can take it out of the current filter.
// Keep keyboard users on the same control in the next available row.
function retainRowFocus(row: HTMLElement) {
  return () => {
    const list = row.parentElement;
    if (!list || !row.contains(document.activeElement)) return;
    const menu = !!document.activeElement?.closest(".row-menu");
    const index = Array.from(list.querySelectorAll(".bookmark-row")).indexOf(row);
    queueMicrotask(() => {
      if (!list.isConnected || row.isConnected || document.activeElement !== document.body) return;
      const rows = list.querySelectorAll<HTMLElement>(".bookmark-row");
      focusLibraryItem(rows[Math.min(index, rows.length - 1)], menu);
    });
  };
}

function restoreLibraryPlace(place: LibraryPlace) {
  const rows = Array.from(document.querySelectorAll<HTMLElement>(".bookmark-row"));
  const anchor = rows.find(row => row.dataset.bookmark === place.anchor);
  const top = anchor && place.offset !== undefined
    ? window.scrollY + anchor.getBoundingClientRect().top - place.offset : place.top;
  window.scrollTo(0, top);
  if (place.focus) {
    const focused = rows.find(row => row.dataset.bookmark === place.focus?.id);
    focusLibraryItem(focused ?? rows[Math.min(place.focus.index, rows.length - 1)]);
  }
}

const savedDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const tabs = ["all", "reading", "videos", "x", "downloaded"] as const;
const tabLabels = { all: "All", reading: "Reading", videos: "Videos", x: "Posts", downloaded: "Downloaded" };
const bucketIcons = { all: BookmarkIcon, reading: BookOpen, videos: SquarePlay, x: XMark, downloaded: CloudCheck };
const sources = {
  web: "Web",
  mobile_web: "Mobile web",
  extension: "Extension",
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
    <Dialog busy={busy} dismissable={false} onClose={onCancel} title={multiple ? "Remove saved posts?" : "Delete bookmark?"}>
      <p>&ldquo;{bookmark.title}&rdquo;</p>
      {bookmark.share_url && <p>The public link will stop working once this device syncs.</p>}
      {multiple && <label className="field"><span>Remove</span>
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
          Cancel
        </button>
        <button className="button button-danger" disabled={busy} onClick={() => onConfirm(choice === "all" ? saves.map(s => s.id) : [choice])} type="button">
          {busy ? "Deleting…" : "Delete"}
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
    <Dialog busy={busy} onClose={onClose} placement="top" title="Edit title">
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Title</span>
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
            Cancel
          </button>
          <button className="button" disabled={busy || !next} type="submit">
            {busy ? "Saving…" : "Save"}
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
        {live.playing ? "Playing" : "Paused"}
      </span>
      {duration > 0 && (
        <span className="meta-duration">
          <RowProgress fraction={time / duration} />
          {left} min left
        </span>
      )}
    </>
  );
}

function RowProgress({ fraction }: { fraction: number }) {
  const value = Math.min(1, Math.max(0, fraction));
  return (
    <svg className="row-progress" viewBox="0 0 16 16" width="14" height="14"
      role="img" aria-label={`${Math.round(value * 100)}% complete`}>
      <circle cx="8" cy="8" r="6" opacity="0.2" />
      <circle cx="8" cy="8" r="6" pathLength="1" strokeDasharray={`${value} 1`} />
    </svg>
  );
}

function BookmarkRow({
  bookmark,
  compact,
  available,
  queued,
  progress,
  finished,
  live,
  onDelete,
  onRename,
  onSetRead,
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
  onDelete: () => void;
  onRename: () => void;
  onSetRead: (id: string, read: boolean) => void;
  sharing: ReturnType<typeof useSharing>;
}) {
  const auth = useAuth();
  const offline = useOffline();
  const location = useLocation();
  const menu = useMenu<HTMLDivElement>();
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
  const readableArticle = !video && !x && !bookmark.preview && bookmark.extraction_status === "complete"
    ? bookmark.articleId : null;
  const read = video ? watch.watched : !!readableArticle && finished;
  const watching = video && !watch.watched && watch.duration > 0 && watch.position > 0;
  const date = new Date(bookmark.created_at);
  const saved = [Number.isFinite(date.getTime()) && savedDate.format(date), sources[bookmark.saved_via]]
    .filter(Boolean).join(" · ");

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
        <span className="bookmark-title" dir="auto">
          {bookmark.title}
          {destination.kind === "source" && <ArrowUpRight aria-label="opens original" size={14} />}
        </span>
        <span className="bookmark-meta" title={`Saved ${saved}`}>
          {live ? (
            <Listening live={live} />
          ) : (
            <>
              {x ? (
                <>
                  <span className="meta-lead">
                    <XMark aria-label="X" role="img" size={10.5} />
                    {x.handle ? (
                      <span>@{x.handle}</span>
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
                  {video && <SquarePlay aria-label="video" role="img" size={14} />}
                  <span>{(video && bookmark.site_name) || getDomain(bookmark.url).replace(/^www\./, "")}</span>
                </span>
              )}
              {bookmark.video?.provider === "youtube" && bookmark.site_name && <span className="meta-provider">YouTube</span>}
              {timed && bookmark.author && (
                <span className="meta-author"><span dir="auto">{bookmark.author}</span></span>
              )}
              {(timed || (read && !video)) && (
                <span className="meta-duration">
                  {!!progress && <RowProgress fraction={progress} />}
                  {progress
                    ? `${Math.max(1, Math.ceil(minutes * (1 - progress)))} min left`
                    : read
                      ? <><CircleCheck aria-hidden size={13} /> Read</>
                      : `${minutes} min`}
                </span>
              )}
              {bookmark.preview && destination.kind !== "unavailable" && (
                <span title="only the part before a paywall or sign-up may have been saved">
                  Possible preview
                </span>
              )}
              {video && watch.watched ? (
                <span className="meta-duration"><CircleCheck aria-hidden size={13} /> Watched</span>
              ) : video && watch.duration > 0 ? (
                <span className="meta-duration">
                  {watching && <RowProgress fraction={watch.position / watch.duration} />}
                  {watching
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
                  <span>Link only</span>
                ))}
              {destination.kind === "unavailable" && (
                copy ? (
                  <span className="meta-mark" title={queued ? "download queued" : "download when online"}>
                    <Download aria-hidden="true" size={13} />
                    {queued ? "Queued" : "Download"}
                  </span>
                ) : <span>Online only</span>
              )}
              {(bookmark.share_url || available) && (
                <span className="meta-mark">
                  {bookmark.share_url && (
                    <Globe aria-label="reader view is shared" role="img" size={14}>
                      <title>Reader view is shared</title>
                    </Globe>
                  )}
                  {available && (
                    <CloudCheck aria-label="available offline" role="img" size={15}>
                      <title>Available offline</title>
                    </CloudCheck>
                  )}
                </span>
              )}
            </>
          )}
        </span>
        <time className="visually-hidden" dateTime={bookmark.created_at}>
          {formatDate(bookmark.created_at)}
        </time>
      </span>
      {!compact && bookmark.image_url && bookmark.image_url !== failedImage && (
        <span className="bookmark-picture">
          <img
            className="bookmark-image"
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            src={bookmark.image_url}
            onError={() => setFailedImage(bookmark.image_url!)}
          />
        </span>
      )}
    </>
  );

  return (
    <article
      ref={retainRowFocus}
      data-bookmark={bookmark.id}
      className={`bookmark-row${compact ? " compact" : ""}${x ? " x-row" : ""}${read && !live ? " is-read" : ""}${live ? " is-live" : ""}`}
    >
      {reader || destination.kind === "watch" || destination.kind === "x" ? (
        <Link
          className="bookmark-link"
          to={destination.href}
          state={{ from: "/" + location.search }}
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
      <div ref={menu.container} className="row-menu">
        <button
          {...menu.button}
          className="icon-button"
          aria-label={`options for ${bookmark.title}`}
          title="More actions"
          data-haptic="light"
          disabled={busy}
          type="button"
        >
          <Ellipsis aria-hidden="true" size={19} />
        </button>
        {menu.open && (
          <div {...menu.panel} aria-label="bookmark actions" className="menu">
            <p className="save-details" role="presentation"><span className="visually-hidden">Saved </span>{saved}</p>
            <div className="menu-separator" role="separator" />
            {readableArticle && (
              <button className="menu-item" role="menuitem" type="button"
                onClick={() => onSetRead(readableArticle, !read)}>
                {read ? <Circle aria-hidden /> : <CircleCheck aria-hidden />} {read ? "Mark unread" : "Mark read"}
              </button>
            )}
            {video && (
              <button className="menu-item" role="menuitem" type="button"
                onClick={() => history.set(bookmark.id, 0, watch.duration, !watch.watched)}>
                {watch.watched ? <Circle aria-hidden /> : <CircleCheck aria-hidden />} {watch.watched ? "Mark unwatched" : "Mark watched"}
              </button>
            )}
            {x && destination.kind === "x" && x.count > 1 && (
              <Link className="menu-item" role="menuitem" to={destination.href + "#post-" + x.post_id}
                state={{ from: "/" + location.search }}>
                <BookOpen aria-hidden="true" /> {x.post_number ? "Jump to post " + x.post_number : "Jump to saved post"}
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
                <ArrowUpRight aria-hidden="true" /> Open original
              </a>
            )}
            {copy && !available && (
              <button className="menu-item" role="menuitem" type="button" disabled={queued && !offline.online}
                onClick={() => void download()}>
                <Download aria-hidden="true" /> {offline.online ? "Download" : queued ? "Download queued" : "Download when online"}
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
                <Share2 aria-hidden="true" /> Share reader view
              </button>
            )}
            <button
              className="menu-item"
              onClick={() => sharing.shareOriginal(bookmark)}
              role="menuitem"
              type="button"
            >
              <Link2 aria-hidden="true" /> Share original link
            </button>
            {bookmark.share_url && (
              <button
                className="menu-item"
                disabled={!offline.online || sharing.busy}
                onClick={() => void sharing.stopSharing(bookmark)}
                role="menuitem"
                type="button"
              >
                <Link2Off aria-hidden="true" /> Stop sharing
              </button>
            )}
            <button
              className="menu-item"
              onClick={onRename}
              role="menuitem"
              type="button"
            >
              <PencilLine aria-hidden="true" /> Edit title
            </button>
            {canRetry && (
              <button
                className="menu-item"
                disabled={!offline.online || bookmark.extraction_status === "pending"}
                onClick={() => void retry()}
                role="menuitem"
                type="button"
              >
                <RefreshCw aria-hidden="true" /> Retry reader
              </button>
            )}
            <div className="menu-separator" role="separator" />
            <button
              className="menu-item menu-danger"
              data-haptic="warning"
              onClick={onDelete}
              role="menuitem"
              type="button"
            >
              <Trash2 aria-hidden="true" /> {(bookmark.saves?.length ?? 0) > 1 ? "Manage saves" : "Delete"}
            </button>
          </div>
        )}
      </div>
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

function LibrarySearch({ input, query, onSearch, onClose }: {
  input: RefObject<HTMLInputElement | null>;
  query: string;
  onSearch: (value: string) => void;
  onClose: () => void;
}) {
  // The router can commit a query after the next keystroke. Echo edits immediately
  // in the field, then hand control back to the URL when the results catch up.
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === query) setDraft(null);
  const value = draft ?? query;

  function edit(next: string) {
    setDraft(next);
    onSearch(next);
  }

  return (
    <div className="search-field" role="search" onClick={(event) => {
      if (!(event.target as Element).closest("button")) input.current?.focus();
    }}>
      <Search aria-hidden="true" size={17} />
      <input
        ref={input}
        aria-label="Search library"
        aria-keyshortcuts="/"
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        enterKeyHint="search"
        placeholder="Title, author or site"
        spellCheck={false}
        value={value}
        onChange={(event) => edit(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") value ? edit("") : onClose();
          if (event.key === "Enter") input.current?.blur();
        }}
      />
      {value ? (
        <button
          aria-label="clear search"
          className="icon-button"
          onClick={() => {
            edit("");
            input.current?.focus();
          }}
          title="Clear search"
          type="button"
        >
          <X aria-hidden="true" size={16} />
        </button>
      ) : (
        <kbd aria-hidden="true">/</kbd>
      )}
    </div>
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
  const searchToggle = useRef<HTMLButtonElement>(null);
  const searchOrigin = useRef<HTMLElement | null>(null);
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
  const [{ positions, finished }, setProgress] = useState(readProgress);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (!event.key || event.key.startsWith("url_keep_reading:")) setProgress(readProgress());
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);
  const choices = activeTab === "videos" ? videoFilters : activeTab === "reading" ? readingFilters : [];
  const filter = choices.find(value => value === params.get("show")) ?? "all";
  const tabMark = useSelectionMark(activeTab);
  const filterMark = useSelectionMark(filter);

  function markRead(id: string, read: boolean) {
    if (!setArticleRead(id, read)) {
      toast.error("Couldn’t save your reading progress");
      return;
    }
    setProgress(readProgress());
    toast(read ? "Marked read" : "Marked unread");
  }
  // Download progress and player updates can arrive several times per second. A filter
  // only needs to run again when its rows or its own selection criteria change.
  const downloaded = activeTab === "downloaded" ? readable : undefined;
  const filtered = useMemo(() => {
    if (activeTab === "all") return matches;
    return matches.filter((b) => {
      if (downloaded) return downloaded.has(b.id);
      if (shelf(b) !== activeTab) return false;
      if (activeTab === "reading" && filter !== "all") {
        // Only full reader copies have a reading position on this device.
        const id = b.articleId;
        if (!id || b.preview || b.extraction_status !== "complete") return false;
        if (filter === "in progress") return !!positions[id];
        return filter === "read" ? finished.has(id) : !positions[id] && !finished.has(id);
      }
      switch (filter) {
        case "watched": return history.get(b.id).watched;
        case "unwatched": return !history.get(b.id).watched;
        case "in progress": return history.get(b.id).position > 0;
        default: return true;
      }
    });
  }, [activeTab, matches, downloaded, filter, positions, finished, history, activeTab === "videos" && watchVersion]);
  const showFilters = useMemo(() => {
    if (filter !== "all") return true;
    if (activeTab === "reading") return finished.size > 0 || Object.keys(positions).length > 0;
    return activeTab === "videos" && matches.some(item => {
      if (item.bucket !== "videos") return false;
      const state = history.get(item.id);
      return state.sequence || state.watched || state.position;
    });
  }, [activeTab, matches, filter, positions, finished, history, watchVersion]);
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

  // The page count belongs to one view of the list and starts over when it changes.
  const view = activeTab + "\n" + filter + "\n" + needle;
  const [returning] = useState(() => {
    const saved = libraryPlaces.get(offline.manager);
    return saved?.key === location.key ? saved : undefined;
  });
  const [page, setPage] = useState(() => ({
    view,
    count: returning?.count ?? PAGE_SIZE,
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
    window.scrollTo(0, 0);
  }, [activeTab, filter]);

  const leaving = useRef({ key: location.key, count });
  useLayoutEffect(() => {
    leaving.current = { key: location.key, count };
  }, [location.key, count]);
  useLayoutEffect(() => {
    if (loading) return;
    if (returning) {
      // The reader flushes its last scroll when the screens swap.
      setProgress(readProgress());
      restoreLibraryPlace(returning);
      libraryPlaces.delete(offline.manager);
    }
    return () => {
      libraryPlaces.set(offline.manager, currentLibraryPlace(leaving.current));
    };
  }, [loading, offline.manager, returning]);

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
      openSearch();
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

  function openSearch() {
    const active = document.activeElement;
    searchOrigin.current = active instanceof HTMLElement && active !== document.body ? active : null;
    // Focus while the tap is still active so mobile browsers open the keyboard.
    flushSync(() => setSearchOpen(true));
    search.current?.focus({ preventScroll: true });
  }

  function setQuery(value: string) {
    window.scrollTo(0, 0);
    const next = new URLSearchParams(params);
    if (value) next.set("q", value);
    else next.delete("q");
    setParams(next, { replace: true });
  }

  function closeSearch() {
    if (query) setQuery("");
    setSearchOpen(false);
    search.current?.blur();
    const origin = searchOrigin.current;
    searchOrigin.current = null;
    requestAnimationFrame(() => {
      const target = origin?.isConnected ? origin : searchToggle.current;
      target?.focus({ preventScroll: true });
    });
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

  const EmptyIcon = needle ? SearchX : bucketIcons[activeTab];
  const firstSave = !pending && !rows.length && !query && activeTab === "all" && !changes.length && !error;
  const kind = activeTab === "videos" ? "videos" : "articles";
  const today = new Date();
  let group = "";

  return (
    <div className="page library-page">
      <header className="library-header" data-empty={firstSave || undefined}>
        <div className={`page-header library-toolbar${searchOpen || query ? " searching" : ""}`}>
          <BrandLogo />
          <button
            aria-label="Close search"
            className="icon-button search-back"
            onClick={closeSearch}
            type="button"
          >
            <ArrowLeft aria-hidden="true" size={21} />
          </button>
          <LibrarySearch
            input={search}
            query={query}
            onSearch={(value) => {
              setSearchOpen(true);
              setQuery(value);
            }}
            onClose={closeSearch}
          />
          <nav className="nav" aria-label="Main">
            {!offline.online && <OfflineIndicator />}
            <StandaloneControls />
            <button
              aria-label="open search"
              className="icon-button search-toggle"
              onClick={openSearch}
              ref={searchToggle}
              title="Search"
              type="button"
            >
              <Search aria-hidden="true" size={21} />
            </button>
            <Link
              aria-label="settings"
              className="icon-button"
              state={{ from: "/" + location.search }}
              title="Settings"
              to="/settings"
            >
              <Settings aria-hidden="true" size={20} />
            </Link>
            <Link
              aria-label="Add link"
              className="icon-button add-link"
              data-haptic="light"
              state={{ modal: true }}
              title="Add link"
              to={{ pathname: "/add", search: location.search }}
            >
              <Plus aria-hidden="true" size={22} />
            </Link>
          </nav>
        </div>
        {!firstSave && <nav aria-label="bookmark filters" className="chips">
          {tabs.map((tab) => {
            const Icon = bucketIcons[tab];
            const next = new URLSearchParams(shared ? undefined : params);
            next.delete("show");
            if (tab === "all") next.delete("tab");
            else next.set("tab", tab);
            const total = loading ? "…" : totals[tab];
            return (
              <Link
                key={tab}
                aria-current={activeTab === tab ? "page" : undefined}
                aria-label={`${tabLabels[tab]} ${total}`}
                className="chip"
                data-haptic="selection"
                title={tab === "x" ? "X posts, threads and articles" : tabLabels[tab]}
                to={{ pathname: "/", search: next.toString() }}
              >
                <Icon aria-hidden="true" size={tab === "x" ? 15 : 18} />
                <span className="chip-name">{tabLabels[tab]}</span>{" "}
                <span className="chip-count" data-short={typeof total === "number" && total >= 1000 ? compactCount.format(total) : undefined}>
                  {total}
                </span>
                {activeTab === tab && tabMark}
              </Link>
            );
          })}
        </nav>}
      </header>
      <main>
        <h1 className="visually-hidden">Library</h1>
        {showFilters && (
          <div aria-label={`Filter ${kind}`} className="progress-filter" role="group" onKeyDown={selectWithArrows}>
            {choices.map((choice) => (
              <button
                key={choice}
                aria-label={choice === "all" ? `all ${kind}` : choice}
                aria-pressed={filter === choice}
                data-haptic="selection"
                onClick={() => {
                  const next = new URLSearchParams(params);
                  if (choice === "all") next.delete("show");
                  else next.set("show", choice);
                  setParams(next, { replace: true });
                }}
                type="button"
              >
                {filter === choice && filterMark}
                {choice.charAt(0).toUpperCase() + choice.slice(1)}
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
        <span className="visually-hidden" role="status">
          {!pending && filtered.length > 0 && needle && `${filtered.length} ${filtered.length === 1 ? "result" : "results"}`}
        </span>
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
                  onDelete={() => {
                    setDeleteError(null);
                    setDeleting(bookmark);
                  }}
                  onRename={() => setRenaming(bookmark)}
                  onSetRead={markRead}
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
              Show more
            </button>
          )}
          {!error && filtered.length === 0 && (
            <div className="empty" role="status">
              {pending ? (
                <span className="shown-if-slow"><Working label="Loading library" /></span>
              ) : (
                <>
                  <EmptyIcon aria-hidden="true" className="empty-icon" size={32} strokeWidth={1.6} />
                  {needle ? (
                    <>
                      <h2>{matches.length ? "No matches in this view" : "No results"}</h2>
                      {matches.length > 0 && activeTab !== "all" ? (
                        <Link className="text-action" to={{ search: new URLSearchParams({ q: query }).toString() }}>
                          Search all saves
                        </Link>
                      ) : (
                        <button className="text-action" onClick={closeSearch} type="button">
                          Clear search
                        </button>
                      )}
                    </>
                  ) : filter !== "all" ? (
                    <>
                      <h2>No {kind} in this view</h2>
                      <Link className="text-action" to={`/?tab=${activeTab}`}>Show all {kind}</Link>
                    </>
                  ) : activeTab === "downloaded" ? (
                    <>
                      <h2>No downloads yet</h2>
                      <p>Open an article online or choose Download from its menu.</p>
                    </>
                  ) : (
                    <>
                      <h2>{activeTab === "all" ? "Nothing saved yet" : activeTab === "videos" ?
                        "No videos yet" : activeTab === "x" ? "No X posts yet" : "No articles yet"}</h2>
                      {firstSave && <p>Save articles, videos and X posts in your private library.</p>}
                      {changes.length === 0 && (
                        <Link className="button" state={{ modal: true }} to={"/add" + location.search}>
                          <Plus aria-hidden="true" size={17} /> Add link
                        </Link>
                      )}
                      {firstSave && (
                        <div className="library-setup">
                          <Link state={{ from: "/" }} to="/settings#connect">
                            <Smartphone aria-hidden size={16} /> Connect a device
                          </Link>
                          <Link state={{ from: "/" }} to="/settings#transfer">
                            <ArrowUpFromLine aria-hidden size={16} /> Import library
                          </Link>
                        </div>
                      )}
                    </>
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

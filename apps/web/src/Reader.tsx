import { ApiError } from "@url-keep/api-client";
import {
  toReadableBookmarkUrl,
  type ExtractionStatus,
  type ArticleFailureCode,
  type Bookmark,
  type PublicShareArticle,
} from "@url-keep/shared";
import { ArrowLeft, ArrowUpRight, Moon, Share2, Sun } from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { sanitizeArticleHtml } from "./article-sanitize";
import { ReaderDockContext } from "./audio/dock";
import type { OfflineArticle } from "./offline/db";
import { shareLink } from "./pwa";
import { currentScrollRatio, getReadingPosition, saveReadingPosition } from "./reading-position";
import { API_ORIGIN, useAuth, useOffline } from "./session";
import { ShareDialog } from "./ShareDialog";
import { useTheme } from "./theme";
import { toast } from "./toast";
import {
  BrandLogo,
  Segmented,
  copyToClipboard,
  estimateReadMinutes,
  formatError,
  getDomain,
  useDismiss,
} from "./ui";

const ArticleAudio = lazy(() =>
  import("./audio/ArticleAudio").then((mod) => ({ default: mod.ArticleAudio })),
);

const READER_TEXT_SIZE_KEY = "url_keep_reader_text_size";
const POSITION_SAVE_DELAY_MS = 400;
type ReaderTextSize = "s" | "m" | "l";

type ReaderLocationState = {
  from?: string;
};

const READER_TEXT_SIZE_OPTIONS: Array<{ label: string; name: string; value: ReaderTextSize }> = [
  { label: "S", name: "S text size", value: "s" },
  { label: "M", name: "M text size", value: "m" },
  { label: "L", name: "L text size", value: "l" },
];

function readStoredReaderTextSize(): ReaderTextSize {
  try {
    const raw = window.localStorage.getItem(READER_TEXT_SIZE_KEY);
    return raw === "s" || raw === "m" || raw === "l" ? raw : "m";
  } catch {
    return "m";
  }
}

function writeStoredReaderTextSize(value: ReaderTextSize) {
  try {
    window.localStorage.setItem(READER_TEXT_SIZE_KEY, value);
  } catch {
    // Ignore storage errors and keep the in-memory preference.
  }
}

function formatOptionalDate(value: string | null | undefined) {
  if (!value) {
    return null;
  }

  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + "T00:00:00" : value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
}

function normalizeMetadataLabel(value: string | null | undefined) {
  return value?.trim().replace(/\s+/g, " ").toLowerCase() ?? "";
}

function cleanMetadataLabel(value: string | null | undefined) {
  const cleaned = value?.trim().replace(/\s+/g, " ") ?? "";
  const pairs: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["“", "”"],
  ];
  const wrapping = pairs.find(([start, end]) => cleaned.startsWith(start) && cleaned.endsWith(end));
  return wrapping && cleaned.length > 2 ? cleaned.slice(1, -1).trim() : cleaned;
}

function formatExtractionError(reason?: ArticleFailureCode | null) {
  switch (reason) {
    case "access_denied":
      return "this site blocked server access. try sharing the loaded page from Safari or Chrome.";
    case "fetch_error":
      return "could not reach this page";
    case "timeout":
      return "page took too long to respond";
    case "unsupported_content_type":
      return "this page is not an article";
    case "transport_overflow":
      return "this page is too large for reader extraction";
    case "stored_content_too_large":
      return "the readable article is too large to store";
    case "no_readable_content":
      return "no article content found on this page";
    case "parse_error":
    case "readability_error":
      return "this page's markup confused the server reader. try sharing the loaded page from Safari or Chrome.";
    default:
      return "couldn’t prepare this article for the reader";
  }
}

const IMAGE_RENDITION_SUFFIX =
  /[-_](?:\d{2,5}x\d{2,5}|(?:article|desktop|facebook|featured|hero|jumbo|landscape|large|lead|master|medium|mobile|og|portrait|small|social|square|thumb|thumbnail|twitter|video|wide)[a-z0-9]*)(?=\.[^./]+$|$)/i;

function imageAssetKey(value: string, sourceUrl: string): string | null {
  try {
    const url = new URL(value, sourceUrl);
    url.hash = "";
    url.search = "";
    url.pathname = url.pathname.replace(IMAGE_RENDITION_SUFFIX, "");
    return url.href;
  } catch {
    return null;
  }
}

function articleContainsImage(html: string, imageUrl: string, sourceUrl: string): boolean {
  const template = document.createElement("template");
  template.innerHTML = html;

  const target = imageAssetKey(imageUrl, sourceUrl);
  if (!target) return false;

  return [...template.content.querySelectorAll("img[src]")].some(
    (image) => imageAssetKey(image.getAttribute("src")!, sourceUrl) === target,
  );
}

function ReaderLeadImage({ src }: { src: string }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;

  return (
    <figure className="reader-lead-image">
      <img alt="" referrerPolicy="no-referrer" src={src} onError={() => setHidden(true)} />
    </figure>
  );
}

export function ReaderDocument({
  header,
  title,
  sourceUrl,
  imageUrl,
  siteName,
  author,
  publishedDate,
  wordCount,
  contentHtml,
  extractionStatus,
  extractionError,
  sourceAvailable = true,
  shareAction,
  audioControl,
}: {
  header: ReactNode;
  title: string;
  sourceUrl: string;
  imageUrl?: string | null;
  siteName?: string | null;
  author?: string | null;
  publishedDate?: string | null;
  wordCount?: number | null;
  contentHtml?: string | null;
  extractionStatus: ExtractionStatus;
  extractionError?: ArticleFailureCode | null;
  sourceAvailable?: boolean;
  shareAction?: {
    busy: boolean;
    onClick: () => void;
  };
  audioControl?: ReactNode;
}) {
  const { theme, setPreference } = useTheme();
  const [textSize, setTextSize] = useState<ReaderTextSize>(() => readStoredReaderTextSize());
  const [preferencesMenuOpen, setPreferencesMenuOpen] = useState(false);
  const [dock, setDock] = useState<HTMLElement | null>(null);
  const preferencesControlRef = useRef<HTMLSpanElement | null>(null);
  const otherTheme = theme === "light" ? "dark" : "light";

  useEffect(() => {
    writeStoredReaderTextSize(textSize);
  }, [textSize]);

  useDismiss(preferencesMenuOpen, preferencesControlRef, () => setPreferencesMenuOpen(false));

  const html = useMemo(
    () => (contentHtml ? sanitizeArticleHtml(contentHtml, API_ORIGIN) : null),
    [contentHtml],
  );
  const resolvedPublishedDate = formatOptionalDate(publishedDate);
  const readMinutes = wordCount ? estimateReadMinutes(wordCount) : null;
  const sourceHref = toReadableBookmarkUrl(sourceUrl);
  const cleanedAuthor = cleanMetadataLabel(author);
  const cleanedSiteName = cleanMetadataLabel(siteName);
  const normalizedAuthor = normalizeMetadataLabel(cleanedAuthor);
  const normalizedSiteName = normalizeMetadataLabel(cleanedSiteName);
  const primarySourceLabel = cleanedSiteName || getDomain(sourceUrl);
  const secondaryAuthorLabel =
    cleanedAuthor && normalizedAuthor !== normalizedSiteName ? cleanedAuthor : null;
  const showLeadImage = useMemo(
    () => Boolean(imageUrl && html && !articleContainsImage(html, imageUrl, sourceUrl)),
    [html, imageUrl, sourceUrl],
  );
  const readable = extractionStatus === "complete" && Boolean(html);

  return (
    <ReaderDockContext.Provider value={dock}>
      <header className="page-header reader-page-header">
        <span className="reader-page-leading">{header}</span>
        <span aria-label="Reader controls" className="reader-toolbar" role="toolbar">
          {shareAction ? (
            <button
              aria-label={shareAction.busy ? "Sharing article" : "Share article"}
              className="icon-button icon-button-outline"
              data-haptic="light"
              disabled={shareAction.busy}
              onClick={shareAction.onClick}
              title={shareAction.busy ? "Sharing" : "Share"}
              type="button"
            >
              <Share2 aria-hidden="true" size={16} strokeWidth={1.8} />
            </button>
          ) : null}
          {audioControl}
          <span className="reader-preferences-control" ref={preferencesControlRef}>
            <button
              aria-expanded={preferencesMenuOpen}
              aria-label="Reading preferences"
              className="icon-button icon-button-outline reader-preferences-trigger"
              data-haptic="light"
              onClick={() => setPreferencesMenuOpen((open) => !open)}
              title="Reading preferences"
              type="button"
            >
              Aa
            </button>
            {preferencesMenuOpen ? (
              <span aria-label="Reading preferences" className="reader-preferences-menu" role="group">
                <Segmented
                  label="Text size"
                  onChange={setTextSize}
                  options={READER_TEXT_SIZE_OPTIONS}
                  value={textSize}
                />
                <span aria-hidden="true" className="reader-preferences-divider" />
                <button
                  aria-label={`Switch to ${otherTheme} theme`}
                  className="icon-button"
                  data-haptic="selection"
                  onClick={() => setPreference(otherTheme)}
                  title={`Switch to ${otherTheme} theme`}
                  type="button"
                >
                  {theme === "light" ? (
                    <Moon aria-hidden="true" size={15} strokeWidth={1.8} />
                  ) : (
                    <Sun aria-hidden="true" size={15} strokeWidth={1.8} />
                  )}
                </button>
              </span>
            ) : null}
          </span>
          {sourceAvailable ? (
            <a
              aria-label="Read on web"
              className="icon-button icon-button-outline"
              href={sourceHref}
              rel="noopener noreferrer"
              target="_blank"
              title="Read on web"
            >
              <ArrowUpRight aria-hidden="true" size={16} strokeWidth={1.8} />
            </a>
          ) : (
            <span
              aria-disabled="true"
              aria-label="Read on web unavailable offline"
              className="icon-button icon-button-outline"
              role="link"
              title="Unavailable offline"
            >
              <ArrowUpRight aria-hidden="true" size={16} strokeWidth={1.8} />
            </span>
          )}
        </span>
        <div className="reader-dock" ref={setDock} />
        {readable ? <span aria-hidden="true" className="reader-progress" /> : null}
      </header>
      <article className="reader-shell">
        <header className="reader-header">
          <h1>{title}</h1>
          <div className="reader-meta">
            {primarySourceLabel ? <span className="reader-meta-item">{primarySourceLabel}</span> : null}
            {secondaryAuthorLabel ? (
              <span className="reader-meta-item">{secondaryAuthorLabel}</span>
            ) : null}
            {readMinutes && wordCount ? (
              <span
                aria-label={`${readMinutes} min read, ${wordCount.toLocaleString()} words`}
                className="reader-meta-item reader-meta-tooltip"
                title={`${wordCount.toLocaleString()} words`}
              >
                {readMinutes} min read
              </span>
            ) : null}
            {resolvedPublishedDate ? (
              <span className="reader-meta-item">{resolvedPublishedDate}</span>
            ) : null}
          </div>
        </header>

        {showLeadImage && imageUrl ? <ReaderLeadImage key={imageUrl} src={imageUrl} /> : null}

        {readable && html ? (
          <>
            <div
              className={`reader-content reader-content-size-${textSize}`}
              dangerouslySetInnerHTML={{ __html: html }}
            />
            <footer className="reader-footer">
              <button
                className="text-action"
                onClick={() => {
                  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
                  window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
                }}
                type="button"
              >
                back to top
              </button>
              {sourceAvailable ? (
                <a className="text-action" href={sourceHref} rel="noopener noreferrer" target="_blank">
                  read on web <ArrowUpRight aria-hidden="true" size={14} />
                </a>
              ) : null}
            </footer>
          </>
        ) : (
          <div className="reader-empty">
            <p>
              {extractionStatus === "pending" && "article extraction is still running"}
              {extractionStatus === "failed" && formatExtractionError(extractionError)}
              {extractionStatus === "skipped" && formatExtractionError(extractionError)}
              {!contentHtml &&
                extractionStatus === "complete" &&
                "article content is not available yet"}
            </p>
          </div>
        )}
      </article>
    </ReaderDockContext.Provider>
  );
}

export function ReaderPage() {
  const auth = useAuth();
  const offline = useOffline();
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const state = (location.state as ReaderLocationState | null) ?? null;
  const [bookmark, setBookmark] = useState<Bookmark | null>(null);
  const [article, setArticle] = useState<OfflineArticle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    let active = true;

    const load = async () => {
      if (!id) {
        setError("bookmark not found");
        setLoading(false);
        return;
      }

      setError(null);
      try {
        const [current, cached] = await Promise.all([
          offline.manager.getBookmark(id),
          offline.manager.getArticle(id),
        ]);
        if (!active) return;
        if (!current || !cached) {
          if (!offline.initialized) return;
          throw new Error("article not found");
        }
        setBookmark(current);
        let content = cached;
        if (content.status === "complete" && !content.content_html) {
          if (!offline.online) throw new Error("article not available offline");
          await offline.manager.hydrateArticle(content.id);
          const hydrated = await offline.manager.getArticle(id);
          if (!hydrated?.content_html) throw new Error("article content is not available");
          content = hydrated;
        }
        if (active) {
          setArticle(content);
          setLoading(false);
        }
      } catch (caught) {
        if (active) {
          setArticle(null);
          setError(formatError(caught, "load failed"));
        }
      } finally {
        if (active && offline.initialized) setLoading(false);
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, [id, offline.initialized, offline.manager, offline.online, offline.syncVersion]);

  // Reopen an article where it was left. A layout effect, so the listener is gone
  // before the next page resets the scroll position.
  const readable = Boolean(bookmark && bookmark.id === id && article?.content_html);
  useLayoutEffect(() => {
    if (!id || !readable) return;
    const stored = location.hash ? null : getReadingPosition(id);
    if (stored !== null) {
      const range = document.documentElement.scrollHeight - window.innerHeight;
      window.scrollTo(0, Math.round(stored * range));
    }
    let latest: number | null = null;
    let timer = 0;
    const persist = () => {
      timer = 0;
      if (latest !== null) saveReadingPosition(id, latest);
    };
    const onScroll = () => {
      latest = currentScrollRatio();
      if (!timer) timer = window.setTimeout(persist, POSITION_SAVE_DELAY_MS);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", persist);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", persist);
      window.clearTimeout(timer);
      persist();
    };
  }, [id, readable]);

  const back = (
    <Link
      aria-label="Back to reading list"
      className="icon-button reader-back-link"
      to={state?.from ?? "/"}
      onClick={(event) => {
        if (
          state?.from &&
          event.button === 0 &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey
        ) {
          event.preventDefault();
          navigate(-1);
        }
      }}
    >
      <ArrowLeft aria-hidden="true" size={20} strokeWidth={1.8} />
    </Link>
  );
  return (
    <div aria-busy={loading} className="page reader-page">
      {(loading || error) && (
        <>
          <header className="page-header reader-page-header">{back}</header>
          <p role={error ? "alert" : "status"} className={error ? "error reader-status" : "muted reader-status"}>
            {error ?? "loading article…"}
          </p>
        </>
      )}
      {sharing && bookmark && (
        <ShareDialog
          articleId={article?.id ?? null}
          bookmark={bookmark}
          onClose={() => setSharing(false)}
        />
      )}
      {bookmark && bookmark.id === id && article ? (
        <ReaderDocument
          audioControl={
            auth.instance.capabilities.narration &&
            article?.id &&
            article.status === "complete" &&
            article.content_html ? (
              <Suspense fallback={null}>
                <ArticleAudio
                  articleId={article.id}
                  artist={article.author ?? bookmark.site_name}
                  bookmarkId={bookmark.id}
                  client={auth.client}
                  initialNarration={article.narration}
                  key={article.id}
                  reveal={location.hash === "#audio"}
                  title={article.title ?? bookmark.title}
                />
              </Suspense>
            ) : null
          }
          author={article?.author}
          contentHtml={article?.content_html}
          extractionError={article?.failure_code}
          extractionStatus={article?.status ?? "pending"}
          header={
            <>
              {back}
              {!offline.online ? <span className="badge">offline</span> : null}
            </>
          }
          imageUrl={bookmark.image_url}
          publishedDate={article?.published_date}
          shareAction={{
            busy: false,
            onClick: () => setSharing(true),
          }}
          siteName={bookmark.site_name}
          sourceAvailable={offline.online}
          sourceUrl={bookmark.url}
          // A title the reader typed wins over the one found on the page.
          title={
            bookmark.title_source === "user" ? bookmark.title : (article?.title ?? bookmark.title)
          }
          wordCount={article?.word_count}
        />
      ) : null}
    </div>
  );
}

export function PublicSharePage() {
  const auth = useAuth();
  const { token } = useParams();
  const [article, setArticle] = useState<(PublicShareArticle & { content_html: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [shareBusy, setShareBusy] = useState(false);

  useEffect(() => {
    let active = true;

    const load = async () => {
      if (!token) {
        setError("share not found");
        setLoading(false);
        return;
      }

      setLoading(true);
      setArticle(null);
      setError(null);
      try {
        const [response, contentHtml] = await Promise.all([
          auth.client.getPublicShareArticle(token),
          auth.client.getPublicShareBody(token),
        ]);
        if (!active) {
          return;
        }
        setArticle({ ...response.item, content_html: contentHtml });
      } catch (caught) {
        if (!active) {
          return;
        }
        if (caught instanceof ApiError && caught.status === 404) {
          setError("share not found");
        } else {
          setError(formatError(caught, "load failed"));
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    void load();

    return () => {
      active = false;
    };
  }, [auth.client, token]);

  const shareArticle = async () => {
    if (!article || !token) return;
    setShareBusy(true);
    try {
      const result = await shareLink(
        {
          title: article.title,
          url: new URL(`/s/${encodeURIComponent(token)}`, window.location.origin).toString(),
        },
        navigator.share?.bind(navigator),
        copyToClipboard,
      );
      if (result === "copied") toast("link copied");
    } catch {
      toast.error("couldn’t share link");
    } finally {
      setShareBusy(false);
    }
  };

  return (
    <div aria-busy={loading} className="page reader-page">
      {(loading || error) && (
        <>
          <header className="page-header reader-page-header">
            <BrandLogo />
          </header>
          <p role={error ? "alert" : "status"} className={error ? "error reader-status" : "muted reader-status"}>
            {error ?? "loading article…"}
          </p>
        </>
      )}
      {article ? (
        <ReaderDocument
          author={article.author}
          contentHtml={article.content_html}
          extractionStatus="complete"
          header={<BrandLogo />}
          imageUrl={article.image_url}
          publishedDate={article.published_date}
          shareAction={{
            busy: shareBusy,
            onClick: () => {
              void shareArticle();
            },
          }}
          siteName={article.site_name}
          sourceUrl={article.url}
          title={article.title}
          wordCount={article.word_count}
        />
      ) : null}
    </div>
  );
}

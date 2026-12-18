import { ApiError } from "@url-keep/api-client";
import {
  toReadableBookmarkUrl,
  type ExtractionStatus,
  type ArticleFailureCode,
  type PublicShareArticle,
} from "@url-keep/shared";
import { ArrowUp, ArrowUpRight, BookX, Ellipsis, Link2, Link2Off, List, Moon, RefreshCw, Share2, Sun } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useLocation, useParams } from "react-router-dom";
import { ContentsDialog, currentSection } from "./Contents";
import { prepareReaderContent } from "./article-sanitize";
import { Prose, ReaderNotes } from "./ReaderNotes";
import type { OfflineArticle } from "./offline/db";
import { PalettePicker } from "./PalettePicker";
import { holdReadingPlace, useReadingPosition } from "./reading-position";
import { useTransitionHold } from "./screen-transition";
import { API_ORIGIN, useAuth, useOffline } from "./session";
import { sendLink, useSharing, type Shareable } from "./share";
import { onDemand } from "./on-demand";
import { useTheme, type ReaderTextSize } from "./theme";
import { LineSpacingPicker, TextSizePicker, TypefacePicker } from "./Typography";
import {
  BackLink,
  BrandLogo,
  InfoTip,
  OfflineIndicator,
  Unavailable,
  estimateReadMinutes,
  formatError,
  getDomain,
  useMenu,
  usePopupPosition,
  useDismiss,
} from "./ui";

const ArticleAudio = onDemand(() => import("./audio/ArticleAudio").then(m => m.ArticleAudio), { inline: true });

function formatOptionalDate(value: string | null | undefined) {
  if (!value) {
    return null;
  }

  // Keep the publisher's calendar day even when midnight UTC is yesterday locally.
  const day = /^\d{4}-\d{2}-\d{2}(?=T|\s|$)/.exec(value)?.[0];
  const date = new Date(day ? day + "T12:00:00" : value);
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
      return "This site blocked access. Try sharing the loaded page from Safari or Chrome.";
    case "fetch_error":
      return "Couldn’t reach this page.";
    case "timeout":
      return "This page took too long to respond.";
    case "unsupported_content_type":
      return "Reader view is unavailable for this type of page.";
    case "transport_overflow":
      return "This page is too large for reader view.";
    case "stored_content_too_large":
      return "This article is too large to save.";
    case "no_readable_content":
      return "No article text was found on this page.";
    case "parse_error":
    case "readability_error":
      return "Couldn’t read this page. Try sharing the loaded page from Safari or Chrome.";
    default:
      return "Couldn’t prepare this article for the reader.";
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

function articleContainsImage(images: string[], imageUrl: string, sourceUrl: string): boolean {
  const target = imageAssetKey(imageUrl, sourceUrl);
  return !!target && images.some(image => imageAssetKey(image, sourceUrl) === target);
}

function previewParts(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const root = template.content;
  const photo = root.querySelector<HTMLImageElement>("img[src]");
  const image = photo?.getAttribute("src");
  const alt = photo?.alt;
  photo?.remove();
  const first = [...root.querySelectorAll("p, div")].find((p) =>
    !p.closest("pre, blockquote, figcaption, table, li") &&
    !p.querySelector("p, div, img, figure, blockquote, table, h1, h2, h3, ul, ol, pre") &&
    Boolean(p.textContent?.trim()),
  );
  const excerpt = first?.innerHTML;
  first?.remove();
  const more = root.textContent?.trim() || root.querySelector("img") ? template.innerHTML : null;
  return { image, alt, excerpt, more };
}

function ReaderLeadImage({ src, alt = "" }: { src: string; alt?: string }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;

  return (
    <figure className="reader-lead-image">
      <img alt={alt} referrerPolicy="no-referrer" src={src} onError={() => setHidden(true)} />
    </figure>
  );
}

function ArticleContents({ article, sections }: {
  article: RefObject<HTMLElement | null>;
  sections: ReturnType<typeof prepareReaderContent>["sections"];
}) {
  const [current, setCurrent] = useState<string | null>(null);
  const firstLevel = sections.reduce((min, section) => Math.min(min, section.level), 6);

  function open() {
    if (article.current) setCurrent(currentSection(article.current.querySelectorAll("[data-section]")));
  }

  function jump(id: string) {
    setCurrent(null);
    // Let the dialog return focus and release the page scroll before moving.
    requestAnimationFrame(() => {
      const target = article.current?.querySelector<HTMLElement>(
        id ? `[data-section="${id}"]` : ".reader-header h1",
      );
      if (!target) return;
      target.focus({ preventScroll: true });
      if (id) target.scrollIntoView({ block: "start" });
      else window.scrollTo(0, 0);
    });
  }

  return (
    <>
      <button className="icon-button" type="button" title="Contents" aria-label="Contents"
        aria-haspopup="dialog" data-haptic="light" onClick={open}>
        <List aria-hidden size={19} />
      </button>
      {current !== null && (
        <ContentsDialog
          title="Contents"
          current={current}
          links={sections.map(({ title, level }, index) => ({
            id: String(index), title, number: index + 1, nested: level > firstLevel,
          }))}
          onJump={jump}
          onClose={() => setCurrent(null)}
        />
      )}
    </>
  );
}

export function ReaderDocument({
  header,
  library,
  title,
  sourceUrl,
  imageUrl,
  siteName,
  author,
  publishedDate,
  wordCount,
  preview,
  previous,
  temporary,
  contentHtml,
  extractionStatus,
  extractionError,
  sourceAvailable = true,
  shareAction,
  moreActions,
  audioControl,
  renderBody,
}: {
  renderBody?: (size: ReaderTextSize) => ReactNode;
  header: ReactNode;
  library?: object;
  title: string;
  sourceUrl: string;
  imageUrl?: string | null;
  siteName?: string | null;
  author?: string | null;
  publishedDate?: string | null;
  wordCount?: number | null;
  preview?: boolean;
  previous?: boolean;
  temporary?: boolean;
  contentHtml?: string | null;
  extractionStatus: ExtractionStatus;
  extractionError?: ArticleFailureCode | null;
  sourceAvailable?: boolean;
  shareAction?: {
    busy: boolean;
    label: string;
    onClick: () => void;
  };
  // Further actions, in a menu beside the share button.
  moreActions?: ReactNode;
  audioControl?: ReactNode;
}) {
  const { theme, setPreference, textSize } = useTheme();
  const [preferencesMenuOpen, setPreferencesMenuOpen] = useState(false);
  const preferencesControlRef = useRef<HTMLSpanElement | null>(null);
  const article = useRef<HTMLElement>(null);
  const otherTheme = theme === "light" ? "dark" : "light";

  useDismiss(preferencesMenuOpen, preferencesControlRef, (reason) => {
    setPreferencesMenuOpen(false);
    if (reason === "escape") preferencesControlRef.current?.querySelector("button")?.focus({ preventScroll: true });
  });
  usePopupPosition(preferencesMenuOpen, preferencesControlRef);

  const content = useMemo(
    () => contentHtml ? prepareReaderContent(contentHtml, API_ORIGIN, preview, library, author) : null,
    [contentHtml, preview, library, author],
  );
  const html = content?.html;
  const resolvedPublishedDate = formatOptionalDate(publishedDate);
  const readMinutes = wordCount && !preview ? estimateReadMinutes(wordCount) : null;
  const sourceHref = toReadableBookmarkUrl(sourceUrl);
  const cleanedAuthor = cleanMetadataLabel(author);
  const cleanedSiteName = cleanMetadataLabel(siteName);
  const normalizedAuthor = normalizeMetadataLabel(cleanedAuthor);
  const normalizedSiteName = normalizeMetadataLabel(cleanedSiteName);
  const primarySourceLabel = cleanedSiteName || getDomain(sourceUrl);
  const secondaryAuthorLabel =
    cleanedAuthor && normalizedAuthor !== normalizedSiteName ? cleanedAuthor : null;
  const showLeadImage = useMemo(
    () => Boolean(!preview && imageUrl && content?.html && !articleContainsImage(content.images, imageUrl, sourceUrl)),
    [preview, content, imageUrl, sourceUrl],
  );
  const readable = extractionStatus === "complete" && Boolean(html || renderBody);
  const sample = useMemo(() => preview && html ? previewParts(html) : null, [preview, html]);
  const photo = sample?.image || imageUrl;

  return (
    <>
      <header className="page-header reader-page-header">
        <span className="reader-page-leading">{header}</span>
        <span aria-label="Reader controls" className="reader-toolbar" role="group">
          {readable && !renderBody && content && content.sections.length > 1 && (
            <ArticleContents article={article} sections={content.sections} />
          )}
          {shareAction ? (
            <button
              aria-label={shareAction.busy ? "Sharing article" : shareAction.label}
              className="icon-button"
              data-haptic="light"
              disabled={shareAction.busy}
              onClick={shareAction.onClick}
              title={shareAction.busy ? "Sharing" : shareAction.label}
              type="button"
            >
              <Share2 aria-hidden="true" size={19} strokeWidth={1.75} />
            </button>
          ) : null}
          {moreActions}
          <span className="reader-preferences-control" ref={preferencesControlRef}>
            <button
              aria-expanded={preferencesMenuOpen}
              aria-label="Reading preferences"
              className="icon-button reader-preferences-trigger"
              data-haptic="light"
              onClick={() => setPreferencesMenuOpen((open) => !open)}
              title="Reading preferences"
              type="button"
            >
              Aa
            </button>
            {preferencesMenuOpen ? (
              <span
                aria-label="Reading preferences"
                className="reader-preferences-menu"
                onClickCapture={holdReadingPlace}
                role="group"
              >
                <span className="reader-size-row">
                  <TextSizePicker />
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
                      <Moon aria-hidden="true" size={18} strokeWidth={1.8} />
                    ) : (
                      <Sun aria-hidden="true" size={18} strokeWidth={1.8} />
                    )}
                  </button>
                </span>
                <TypefacePicker />
                <LineSpacingPicker />
                <PalettePicker />
              </span>
            ) : null}
          </span>
          {sourceAvailable ? (
            <a
              aria-label="Read on web"
              className="icon-button"
              href={sourceHref}
              rel="noopener noreferrer"
              target="_blank"
              title="Read on web"
            >
              <ArrowUpRight aria-hidden="true" size={20} strokeWidth={1.75} />
            </a>
          ) : (
            <span
              aria-disabled="true"
              aria-label="Read on web unavailable offline"
              className="icon-button"
              role="link"
              title="Unavailable offline"
            >
              <ArrowUpRight aria-hidden="true" size={20} strokeWidth={1.75} />
            </span>
          )}
        </span>
        {readable && !preview ? <span aria-hidden="true" className="reader-progress" /> : null}
      </header>
      {temporary && (
        <p className="muted" role="status">Storage full. You can read this now, but it won’t be available offline.</p>
      )}
      {renderBody ? renderBody(textSize) : <article
        className="reader-shell"
        ref={article}
        data-long-read={html && html.length > 50_000 ? true : undefined}
      >
        <header className="reader-header">
          <div className="reader-meta">
            {primarySourceLabel ? <span className="reader-meta-item">{primarySourceLabel}</span> : null}
            {resolvedPublishedDate ? (
              <span className="reader-meta-item">{resolvedPublishedDate}</span>
            ) : null}
            {readMinutes && wordCount ? (
              <span
                aria-label={`${readMinutes} min read, ${wordCount.toLocaleString()} words`}
                className="reader-meta-item reader-meta-tooltip"
                title={`${wordCount.toLocaleString()} words`}
              >
                {readMinutes} min
              </span>
            ) : null}
          </div>
          <h1 dir="auto" tabIndex={-1}>{title}</h1>
          {secondaryAuthorLabel ? <p className="reader-byline">{secondaryAuthorLabel}</p> : null}
          {previous && (
            <p className="reader-update" role="status">
              <RefreshCw size={14} aria-hidden /> Previous download · update pending
            </p>
          )}
          {preview ? (
            <p className="reader-preview">
              Possible preview
              <InfoTip label="About possible preview">
                Only the part before a paywall or sign-up may have been saved.
              </InfoTip>
            </p>
          ) : null}
          {!preview && audioControl}
        </header>

        {!sample && showLeadImage && imageUrl ? <ReaderLeadImage key={imageUrl} src={imageUrl} /> : null}

        {readable && sample ? (
          <section className="reader-sample" aria-label="Saved preview">
            {photo && <ReaderLeadImage key={photo} src={photo} alt={sample.alt} />}
            {sample.excerpt && (
              <div className={`reader-content reader-content-size-${textSize}`}>
                <Prose html={sample.excerpt} />
              </div>
            )}
            {sourceAvailable ? (
              <a className="reader-publisher" href={sourceHref} rel="noopener noreferrer" target="_blank">
                Read in {primarySourceLabel} <ArrowUpRight aria-hidden="true" size={18} />
              </a>
            ) : <p className="muted">Reconnect to open the original.</p>}
            {sample.more && (
              <details>
                <summary>More from the saved copy</summary>
                <div className={`reader-content reader-content-size-${textSize}`}>
                  <Prose html={sample.more} />
                </div>
              </details>
            )}
          </section>
        ) : readable && html ? (
          <>
            <ReaderNotes html={html} notes={content!.notes} size={textSize} />
            <footer className="reader-footer">
              <button
                className="icon-button"
                aria-label="Back to top"
                title="Back to top"
                onClick={() => {
                  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
                  window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
                }}
                type="button"
              >
                <ArrowUp aria-hidden="true" size={19} />
              </button>
              {sourceAvailable ? (
                <a className="text-action" href={sourceHref} rel="noopener noreferrer" target="_blank">
                  Read on web <ArrowUpRight aria-hidden="true" size={14} />
                </a>
              ) : null}
            </footer>
          </>
        ) : (
          <div className="reader-empty">
            <p>
              {extractionStatus === "pending" && "Preparing reader view…"}
              {extractionStatus === "failed" && formatExtractionError(extractionError)}
              {extractionStatus === "skipped" && formatExtractionError(extractionError)}
              {!contentHtml &&
                extractionStatus === "complete" &&
                "The article text isn’t available yet."}
            </p>
          </div>
        )}
      </article>}
    </>
  );
}

function ReaderActions({
  item,
  online,
  sharing,
}: {
  item: Shareable;
  online: boolean;
  sharing: ReturnType<typeof useSharing>;
}) {
  const menu = useMenu<HTMLSpanElement>();

  // The share button covers the original link when no reader view can be shared.
  const readerView = sharing.canShareReaderView(item);
  if (!readerView && !item.share_url) return null;
  return (
    <span className="reader-actions" ref={menu.container}>
      <button
        {...menu.button}
        aria-label="More actions"
        className="icon-button"
        data-haptic="light"
        title="More actions"
        type="button"
      >
        <Ellipsis aria-hidden="true" size={20} strokeWidth={1.75} />
      </button>
      {menu.open && (
        <span {...menu.panel} aria-label="article actions" className="menu">
          {readerView && (
            <button
              className="menu-item"
              onClick={() => sharing.shareOriginal(item)}
              role="menuitem"
              type="button"
            >
              <Link2 aria-hidden="true" /> Share original link
            </button>
          )}
          {item.share_url && (
            <button
              className="menu-item"
              disabled={!online || sharing.busy}
              onClick={() => void sharing.stopSharing(item)}
              role="menuitem"
              type="button"
            >
              <Link2Off aria-hidden="true" /> Stop sharing
            </button>
          )}
        </span>
      )}
    </span>
  );
}

export function ReaderPage() {
  const { id } = useParams();
  return id ? <Reader key={id} id={id} /> : null;
}

function Reader({ id }: { id: string }) {
  const auth = useAuth();
  const offline = useOffline();
  const location = useLocation();
  const [article, setArticle] = useState<(OfflineArticle & { temporary?: boolean }) | null>(null);
  const temporary = useRef<{ id: string; html: string } | null>(null);
  const [opening, setOpening] = useState<OfflineArticle["bookmark"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const sharing = useSharing();
  useTransitionHold(loading && !opening);

  useEffect(() => {
    let active = true;

    const load = async () => {
      setError(null);
      try {
        let content = await offline.manager.getArticle(id);
        if (!active) return;
        if (!content) {
          if (!offline.initialized) return;
          throw new Error("This save is no longer in your library.");
        }
        if (content.status === "complete" && !content.content_html) {
          const copyId = content.id;
          if (temporary.current?.id !== copyId) {
            setOpening(content.bookmark);
            setLoading(true);
            const copy = await offline.manager.readCopy(id, offline.online, () => offline.manager.hydrateArticle(copyId));
            if (!active) return;
            if (copy && !copy.stored) temporary.current = { id: copyId, html: copy.data };
            content = await offline.manager.getArticle(id);
            if (!active) return;
            void offline.manager.reportCoverage();
          }
          if (!content?.content_html) {
            if (content?.id !== copyId || temporary.current?.id !== copyId) {
              throw new Error("The saved copy changed. Reopen it from your library.");
            }
            setOpening(null);
            setLoading(false);
            setArticle({ ...content, content_html: temporary.current.html, temporary: true });
            return;
          }
        }
        if (active) {
          setOpening(null);
          temporary.current = null;
          setArticle(content);
          setLoading(false);
          if (content.updating && offline.online) {
            // Read the previous download immediately, even if its replacement stalls.
            void offline.manager.hydrateArticle(content.updating)
              .then(() => offline.manager.getArticle(id))
              .then(updated => { if (active && updated?.content_html) setArticle(updated); })
              .catch(() => {});
          }
        }
      } catch (caught) {
        if (active) {
          setArticle(null);
          setError(formatError(caught, "Couldn’t load the saved copy."));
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

  useReadingPosition(article?.content_html && !article.preview ? article.id : undefined, location.hash);
  const bookmark = article?.bookmark;
  const title = bookmark?.title_source === "user" ? bookmark.title : article?.title;
  const shareable: Shareable | null =
    bookmark && article
      ? {
          id: bookmark.id,
          title: title ?? bookmark.title,
          url: bookmark.url,
          share_url: bookmark.share_url,
          extraction_status: article.status,
          articleId: article.status === "complete" && !article.updating ? article.id : null,
        }
      : null;
  const readerView = shareable ? sharing.canShareReaderView(shareable) : false;

  const back = <BackLink label="Back to reading list" />;
  return (
    <main aria-busy={loading} className="page reader-page">
      {(loading || error) && (
        <>
          <header className="page-header reader-page-header">{back}</header>
          {opening && !error && (
            <header className="reader-header">
              <span className="reader-meta">{opening.site_name || getDomain(opening.url)}</span>
              <h1 dir="auto">{opening.title}</h1>
            </header>
          )}
          {error ? (
            <Unavailable icon={BookX} title="Article unavailable"><p>{error}</p></Unavailable>
          ) : (
            <p className="muted reader-status shown-if-slow" role="status">
              {opening ? "Downloading saved text…" : "Loading article…"}
            </p>
          )}
        </>
      )}
      {sharing.confirmation}
      {bookmark && article ? (
        <ReaderDocument
          library={offline.manager}
          audioControl={
            auth.instance.capabilities.narration &&
            !article.updating &&
            article.status === "complete" &&
            article.content_html ? (
              <ArticleAudio
                articleId={article.id}
                artist={article.author ?? bookmark.site_name}
                bookmarkId={bookmark.id}
                client={auth.client}
                initialNarration={article.narration}
                key={article.id}
                title={title ?? bookmark.title}
              />
            ) : null
          }
          author={article.author}
          contentHtml={article.content_html}
          extractionError={article.failure_code}
          extractionStatus={article.status}
          header={
            <>
              {back}
              {!offline.online && <OfflineIndicator />}
            </>
          }
          imageUrl={bookmark.image_url}
          preview={article.preview}
          previous={Boolean(article.updating)}
          temporary={article.temporary}
          publishedDate={article.published_date}
          moreActions={
            shareable ? (
              <ReaderActions item={shareable} online={offline.online} sharing={sharing} />
            ) : null
          }
          shareAction={{
            busy: sharing.busy,
            label: readerView ? "Share reader view" : "Share link",
            onClick: () => {
              if (!shareable) return;
              if (readerView) sharing.shareReaderView(shareable);
              else sharing.shareOriginal(shareable);
            },
          }}
          siteName={bookmark.site_name}
          sourceAvailable={offline.online}
          sourceUrl={bookmark.url}
          title={title ?? bookmark.title}
          wordCount={article.word_count}
        />
      ) : null}
    </main>
  );
}

export function PublicSharePage() {
  const auth = useAuth();
  const { token } = useParams();
  const [article, setArticle] = useState<(PublicShareArticle & { content_html: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    const load = async () => {
      if (!token) {
        setError("Check the address or ask for a new link.");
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
          setError("Check the address or ask for a new link.");
        } else {
          setError(formatError(caught, "Couldn’t open the shared article."));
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

  const shareArticle = () => {
    if (!article || !token) return;
    const url = new URL(`/s/${encodeURIComponent(token)}`, window.location.origin).toString();
    void sendLink(article.title, url);
  };

  return (
    <main aria-busy={loading} className="page reader-page">
      {(loading || error) && (
        <>
          <header className="page-header reader-page-header">
            <BrandLogo />
          </header>
          {error ? (
            <Unavailable icon={Link2Off} title="Link unavailable"><p>{error}</p></Unavailable>
          ) : (
            <p className="muted reader-status shown-if-slow" role="status">Loading article…</p>
          )}
        </>
      )}
      {article ? (
        <ReaderDocument
          author={article.author}
          contentHtml={article.content_html}
          extractionStatus="complete"
          header={<BrandLogo />}
          imageUrl={article.image_url}
          preview={article.preview}
          publishedDate={article.published_date}
          shareAction={{ busy: false, label: "Share article", onClick: shareArticle }}
          siteName={article.site_name}
          sourceUrl={article.url}
          title={article.title}
          wordCount={article.word_count}
        />
      ) : null}
    </main>
  );
}

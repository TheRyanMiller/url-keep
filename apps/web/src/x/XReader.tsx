import { xAddress, xHasCopy, xTitle, type XThread, type XSummary } from "@url-keep/shared";
import {
  ArrowLeft,
  ArrowUp,
  Bookmark,
  CloudCheck,
  List,
  RefreshCw,
  WifiOff,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ReaderDocument } from "../Reader";
import { useAuth, useOffline } from "../session";
import { useTransitionHold } from "../screen-transition";
import { Dialog, formatError } from "../ui";
import { toast } from "../toast";
import { asXBookmark, xLabel, XMark, type LibraryRow } from "./library";
import { ReadingPost, XOutbound, blockId } from "./Content";
import { jumpTo, useXPosition } from "./position";
import "./reader.css";

const external = { target: "_blank", rel: "noopener noreferrer" };

function message(x: XSummary) {
  if (x.status === "loading") return "Looking for the author’s posts and saving an offline copy…";
  if (x.status === "quota") return "Your library is full. Free up space, then try again.";
  if (x.status === "unavailable") return "This post may be private, removed or temporarily unavailable.";
  if (x.status === "error") return "Couldn’t reach this post. Your original link is still saved.";
  return "Read the public post, its author’s replies and any attached X Article here, even offline.";
}

export default function XReader() {
  const { id } = useParams();
  return <Reader key={id} id={id!} />;
}

function Reader({ id }: { id: string }) {
  const { client, instance } = useAuth();
  const { initialized, manager, online, syncVersion, refresh } = useOffline();
  const location = useLocation();
  const navigate = useNavigate();
  const [row, setRow] = useState<LibraryRow>();
  const [thread, setThread] = useState<XThread & { temporary?: boolean }>();
  const temporary = useRef<XThread | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [outline, setOutline] = useState(false);
  const [savedOnly, setSavedOnly] = useState(false);
  const [reload, retry] = useState(0);
  const x = row?.x;
  const posts = thread?.posts ?? [];
  const here = posts.findIndex((p) => p.id === x?.post_id);
  const canFocusPost = posts.length > 1 && here >= 0;
  const single = savedOnly && canFocusPost;
  const preparing = x?.status === "loading";
  const postIds = new Set(row?.saves?.map((s) => s.x!.post_id));
  const canLoad = instance.capabilities.x_threads && online;
  const from = (location.state as { from?: string } | null)?.from;
  useTransitionHold(loading);
  useXPosition(x?.group_id ?? null, thread?.version, location.hash, single);

  useEffect(() => {
    let active = true;
    async function read() {
      const items = await manager.getBookmarks();
      if (!active) return;
      const raw = items.find((b) => b.id === id);
      const bookmark = raw && asXBookmark(raw);
      const summary = bookmark?.x;
      if (!bookmark || !summary) {
        if (initialized) {
          setRow(undefined);
          setThread(undefined);
          setLoading(false);
        }
        return;
      }
      const saves = summary.group_id
        ? items.filter((b) => b.x?.group_id === summary.group_id)
        : [bookmark];
      setRow({ ...bookmark, saves });
      setError("");
      if (!summary.version || !xHasCopy(summary)) {
        setThread(undefined);
        setLoading(false);
        return;
      }
      let copy = await manager.getThread(id);
      if (!active) return;
      if (copy) temporary.current = null;
      else if (temporary.current?.version === summary.version) copy = temporary.current;
      else {
        const version = summary.version;
        const result = await manager.readCopy(id, online, () => manager.hydrateThread(id, version));
        if (!active) return;
        copy = result.data;
        temporary.current = result.stored ? null : copy;
        void manager.reportCoverage();
      }
      if (!active) return;
      setThread(copy?.version !== summary.version ? undefined :
        copy === temporary.current ? { ...copy, temporary: true } : copy);
      setLoading(false);
    }
    void read().catch((e) => {
      if (!active) return;
      setError(formatError(e, "Couldn’t download this copy. Check your connection and try again."));
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [id, manager, online, initialized, syncVersion, reload]);

  useEffect(() => {
    if (!online || !preparing) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 1800);
    return () => clearInterval(timer);
  }, [online, preparing, refresh]);

  useEffect(() => {
    if (!x?.expires_at) return;
    const remaining = x.expires_at - Date.now();
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => retry((n) => n + 1), Math.min(remaining + 100, 2_000_000_000));
    return () => clearTimeout(timer);
  }, [x?.expires_at, reload]);

  async function check() {
    if (!x || !canLoad || busy || preparing) return;
    setBusy(true);
    setError("");
    try {
      await client.refreshX(id);
      await refresh(true);
    } catch (e) {
      toast.error(formatError(e, "Couldn’t start the lookup"));
    } finally {
      setBusy(false);
    }
  }

  // Opening an imported link requests just this post. An error leaves a manual
  // retry, never a new lookup on each manifest poll.
  const requested = useRef(false);
  useEffect(() => {
    if (!x || !canLoad || loading || busy || requested.current || xHasCopy(x)) return;
    if (x.status !== "link" && x.status !== "ready") return;
    requested.current = true;
    void check();
  }, [x, canLoad, loading, busy]);

  const back = (
    <Link
      to={from || "/?tab=x"}
      aria-label="Back to library"
      className="icon-button reader-back-link"
      onClick={(e) => {
        if (from && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.button === 0) {
          e.preventDefault();
          navigate(-1);
        }
      }}
    >
      <ArrowLeft size={20} />
    </Link>
  );
  const sections = posts.flatMap(
    (p) =>
      p.blocks?.flatMap((b, i) =>
        b.kind === "heading" || b.kind === "subheading"
          ? [{ id: blockId(p.id, i), title: b.parts.map((t) => t.text).join("") }]
          : [],
      ) ?? [],
  );
  const jump = (target: string, focusPost = false) => {
    setSavedOnly(focusPost);
    setOutline(false);
    requestAnimationFrame(() => jumpTo(target));
  };
  const show = thread && thread.version === x?.version && xHasCopy(x) ? thread : null;
  const isArticle = x?.article;
  const showsSummary = posts.length > 1 || isArticle || sections.length > 0;
  const checkLabel = isArticle ? "Refresh Article" : "Check for more posts";
  return (
    <div className="page reader-page x-page" aria-busy={loading || preparing}>
      {!row || !x ? (
        <>
          <header className="page-header reader-page-header">{back}</header>
          <p className="reader-status" role="status">
            {error || (loading ? "Opening…" : "This save is no longer in your library.")}
          </p>
        </>
      ) : (
        <ReaderDocument
          header={
            <>
              {back}
              <XMark className="x-reader-logo" aria-label="X" />
            </>
          }
          title={row.title}
          temporary={show?.temporary}
          sourceUrl={row.url}
          sourceAvailable={online}
          extractionStatus={show ? "complete" : "skipped"}
          moreActions={
            <>
              {show && (posts.length > 1 || sections.length > 0) && (
                <button
                  type="button"
                  className="icon-button icon-button-outline"
                  title="Jump to a post or section"
                  aria-label="Jump to a post or section"
                  onClick={() => setOutline(true)}
                >
                  <List size={18} />
                </button>
              )}
              {show && canLoad && (
                <button
                  type="button"
                  className="icon-button icon-button-outline"
                  disabled={busy || preparing}
                  title={checkLabel}
                  aria-label={checkLabel}
                  onClick={() => void check()}
                >
                  <RefreshCw size={16} className={busy || preparing ? "x-spin" : ""} />
                </button>
              )}
            </>
          }
          renderBody={(size) =>
            !show ? (
              <article className="reader-shell x-start">
                <header className="reader-header">
                  <h1 dir="auto">{row.title}</h1>
                  {x.handle && <span className="reader-meta">@{x.handle}</span>}
                </header>
                <div className="stack">
                  <p role="status">
                    {error ||
                      (loading ? "Opening…" : !online && xHasCopy(x) ? "This copy will download when you reconnect."
                        : !online ? "Connect to check for a copy." : message(x))}
                  </p>
                  {x.status === "unavailable" && xAddress(row.url)?.article && (
                    <p className="x-explain">
                      An internal Article link may require sign-in.{" "}
                      <Link to="/add" state={{ modal: true }} className="text-action">
                        Save the public post link
                      </Link>{" "}
                      to match it to this Article.
                    </p>
                  )}
                  <div className="x-actions">
                    {canLoad && !loading && !preparing && (
                      <button
                        className="button"
                        type="button"
                        disabled={busy}
                        onClick={() => (error && x.version ? retry((n) => n + 1) : void check())}
                      >
                        {busy
                          ? "loading…"
                          : x.status === "link"
                            ? isArticle
                              ? "load article"
                              : "load thread"
                            : "try again"}
                      </button>
                    )}
                    {online && (
                      <a className="icon-button" href={row.url} {...external}>
                        <XOutbound />
                      </a>
                    )}
                  </div>
                </div>
              </article>
            ) : (
              <main className="reader-shell x-read">
                {showsSummary && (
                  <div className="x-overview">
                    <div className="reader-meta">
                      <span>{single ? "Saved post" : xLabel(x)}</span>
                      {!single && x.partial && <span>partial</span>}
                      {!show.temporary && <span
                        className="x-available"
                        title={"Downloaded " + new Date(show.checked_at).toLocaleString()}
                      >
                        {online ? <CloudCheck size={14} /> : <WifiOff size={14} />}
                        {online ? "available offline" : "offline"}
                      </span>}
                    </div>
                    {single ? (
                      <button
                        type="button"
                        className="text-action x-jump"
                        aria-label="Show thread"
                        title="Show thread"
                        onClick={() => jump("post-" + x.post_id)}
                      >
                        <List size={15} /> {xLabel(x)}
                      </button>
                    ) : canFocusPost && (
                      <button
                        type="button"
                        className="text-action x-jump"
                        onClick={() => (postIds.size > 1 ? setOutline(true) : jump("post-" + x.post_id))}
                      >
                        <Bookmark size={14} />{" "}
                        {postIds.size > 1 ? postIds.size + " saves" : "Saved at " + (here + 1)}
                      </button>
                    )}
                    {!!sections.length && posts.length === 1 && (
                      <button
                        type="button"
                        className="text-action x-jump"
                        onClick={() => setOutline(true)}
                      >
                        <List size={15} /> {sections.length} sections
                      </button>
                    )}
                  </div>
                )}
                {!showsSummary && !show.earlier && x.partial && (
                  <p className="x-notice">{posts[0]?.preview ? "Preview only" : "Partial thread"}</p>
                )}
                {preparing && (
                  <p role="status" className="x-notice">
                    Checking for updates…
                  </p>
                )}
                {["error", "unavailable", "quota"].includes(x.status) && (
                  <p className="x-notice" role="status">
                    Couldn’t update. Showing the last downloaded copy.
                  </p>
                )}
                {show.earlier && !single && <p className="x-notice">Earlier replies may be missing.</p>}
                {posts.map((post, i) =>
                  single && post.id !== x.post_id ? null : (
                    <ReadingPost
                      key={post.id}
                      post={post}
                      index={i}
                      count={posts.length}
                      saved={postIds.has(post.id)}
                      images={show.images}
                      size={size}
                      online={online}
                    />
                  ),
                )}
                {show.later && !single && <p className="x-notice">More posts may be available on X.</p>}
                {!!show.branches.length && !single && (
                  <aside className="x-notice">
                    The author replied along separate paths.
                    {show.branches.map((branch, i) => (
                      <a
                        key={branch}
                        className="text-action"
                        {...external}
                        href={"https://x.com/i/status/" + branch}
                      >
                        {" "}
                        View branch {i + 1} ↗
                      </a>
                    ))}
                  </aside>
                )}
              </main>
            )
          }
        />
      )}
      {outline && show && (
        <Dialog
          className="x-outline"
          title={posts.length > 1 ? "Jump to post" : "Sections"}
          onClose={() => setOutline(false)}
        >
          <nav>
            <button type="button" onClick={() => jump("")}>
              <ArrowUp size={15} /> Start
            </button>
            {!single && canFocusPost && (
              <button type="button" onClick={() => jump("", true)}>
                <Bookmark size={15} /> Saved post only
              </button>
            )}
            {posts.length > 1 &&
              posts.map((p, i) => (
                <button type="button" key={p.id} onClick={() => jump("post-" + p.id)}>
                  <small>{String(i + 1).padStart(2, "0")}</small>
                  <span>{xTitle(p.headline || p.parts.map((r) => r.text).join(""), p.handle)}</span>
                  {postIds.has(p.id) && (
                    <Bookmark aria-label="Saved here" size={15} fill="currentColor" />
                  )}
                </button>
              ))}
            {sections.map((s, i) => (
              <button type="button" key={s.id} onClick={() => jump(s.id)}>
                <small>{String(i + 1).padStart(2, "0")}</small>
                <span>{s.title}</span>
              </button>
            ))}
          </nav>
        </Dialog>
      )}
    </div>
  );
}

import { useEffect, useRef, useState, type RefObject } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, CheckCircle2, Circle, Share2 } from "lucide-react";
import type { Bookmark } from "@url-keep/shared";
import { useOffline } from "../session";
import { getOfflineDb } from "../offline/db";
import { sendLink } from "../share";
import { useVideos } from "./context";
import { formatTime } from "./progress";

function Player({ item, stop }: { item: Bookmark; stop: RefObject<(() => void) | null> }) {
  const { history } = useVideos();
  const { online } = useOffline();
  const info = item.video!;
  const [start] = useState(() => {
    const state = history.get(item.id);
    return state.watched ? 0 : state.position || info.start;
  });
  const [failed, setFailed] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const media = useRef<HTMLVideoElement>(null);
  const last = useRef(0);
  const manual = useRef(false);
  useEffect(() => {
    stop.current = () => {
      manual.current = true;
      media.current?.pause();
      frame.current?.contentWindow?.postMessage({ pause: true }, "*");
    };
    return () => {
      stop.current = null;
    };
  }, [stop]);
  useEffect(() => {
    if (info.provider !== "youtube" || !online) return;
    const timeout = setTimeout(() => setFailed(true), 16000);
    const message = (e: MessageEvent) => {
      if (
        !frame.current ||
        e.source !== frame.current.contentWindow ||
        e.origin !== location.origin
      )
        return;
      const data = e.data;
      if (data?.ready) clearTimeout(timeout);
      else if (data?.failed) setFailed(true);
      else if (data?.playing) manual.current = false;
      else if (
        !manual.current &&
        typeof data?.watched === "boolean" &&
        Number.isInteger(data.position) &&
        Number.isInteger(data.duration)
      )
        history.set(item.id, data.position, data.duration, data.watched);
    };
    window.addEventListener("message", message);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener("message", message);
    };
  }, [history, item.id, info.provider, online]);
  function checkpoint(el: HTMLVideoElement) {
    if (!manual.current && el.currentTime > 0 && Number.isFinite(el.duration)) {
      last.current = Date.now();
      history.set(item.id, el.currentTime, el.duration, el.ended);
    }
  }
  useEffect(() => {
    const video = media.current;
    function persist() {
      if (video && !video.paused) checkpoint(video);
    }
    window.addEventListener("pagehide", persist);
    return () => {
      persist();
      window.removeEventListener("pagehide", persist);
    };
  }, [item.id]);
  if (failed || !online)
    return (
      <div className="watch-error" role="status">
        {!online ? "offline" : "playback unavailable"}
        {online && (
          <a href={item.url} target="_blank" rel="noreferrer">
            open original ↗
          </a>
        )}
      </div>
    );
  if (info.provider === "file")
    return (
      <video
        ref={media}
        controls
        autoPlay
        playsInline
        src={item.url}
        onError={() => setFailed(true)}
        onLoadedMetadata={(e) => {
          if (start && start < e.currentTarget.duration) e.currentTarget.currentTime = start;
        }}
        onPlay={() => {
          manual.current = false;
        }}
        onSeeked={(e) => {
          if (e.currentTarget.paused) checkpoint(e.currentTarget);
        }}
        onPause={(e) => checkpoint(e.currentTarget)}
        onEnded={(e) => checkpoint(e.currentTarget)}
        onTimeUpdate={(e) => {
          if (!e.currentTarget.paused && Date.now() - last.current > 15000)
            checkpoint(e.currentTarget);
        }}
      />
    );
  const src =
    info.provider === "youtube"
      ? "/player.html#id=" + info.id + "&start=" + start
      : info.provider === "vimeo"
        ? "https://player.vimeo.com/video/" + info.id + "#t=" + start + "s"
        : "https://www.loom.com/embed/" + info.id;
  return (
    <iframe
      title={item.title}
      ref={frame}
      src={src}
      allow="autoplay; fullscreen; picture-in-picture"
    />
  );
}

export default function Watch() {
  const { id } = useParams();
  const { initialized, online, syncVersion } = useOffline();
  const { history } = useVideos();
  const [item, setItem] = useState<Bookmark | null>();
  const stop = useRef<(() => void) | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    if (!initialized || !id) return;
    let alive = true;
    void Promise.all([
      getOfflineDb().then((db) => db.get("bookmarks", id)),
      online
        ? Promise.race([
            history.sync().catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 1500)),
          ])
        : null,
    ])
      .then(([b]) => {
        if (alive) setItem(b?.video ? b : null);
      })
      .catch(() => {
        if (alive) setItem(null);
      });
    return () => {
      alive = false;
    };
  }, [initialized, online, history, id, syncVersion]);
  const state = history.get(id ?? "");
  const action = state.watched ? "mark unwatched" : "mark watched";
  return (
    <main className="page watch">
      <header className="page-header">
        <button
          className="icon-button"
          aria-label="back to library"
          onClick={() => (location.state?.from ? navigate(-1) : navigate("/", { replace: true }))}
        >
          <ArrowLeft size={20} />
        </button>
        {item && (
          <div className="nav">
            <button
              className="icon-button"
              title={action}
              aria-label={action}
              onClick={() => {
                stop.current?.();
                history.set(item.id, 0, state.duration, !state.watched);
              }}
            >
              {state.watched ? <CheckCircle2 size={19} /> : <Circle size={19} />}
            </button>
            <button
              className="icon-button"
              aria-label="share"
              title="share"
              onClick={() => void sendLink(item.title, item.url)}
            >
              <Share2 size={19} />
            </button>
            <a
              className="icon-button"
              href={item.url}
              aria-label="open original"
              title="open original"
              target="_blank"
              rel="noreferrer"
            >
              <ArrowUpRight size={21} />
            </a>
          </div>
        )}
      </header>
      {item ? (
        <>
          <section className="watch-player">
            <Player key={item.id} item={item} stop={stop} />
          </section>
          <h1>{item.title}</h1>
          <div className="bookmark-meta">
            {item.site_name && <span>{item.site_name}</span>}
            <span>
              {item.video?.provider === "youtube" ? "YouTube" : new URL(item.url).hostname}
            </span>
            {state.duration > 0 && <span>{formatTime(state.duration)}</span>}
          </div>
        </>
      ) : item === null ? (
        <Link to="/">video unavailable · back to library</Link>
      ) : null}
    </main>
  );
}

import { useEffect, useRef, useState, type RefObject } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, CheckCircle2, Circle, Share2 } from "lucide-react";
import { videoInfo, type Bookmark } from "@url-keep/shared";
import { useOffline } from "../session";
import { getOfflineDb } from "../offline/db";
import { sendLink } from "../share";
import { useVideos } from "./context";
import { formatTime } from "./progress";
import { DownloadButton } from "./Storage";

function Player({ item, stop }: { item: Bookmark; stop: RefObject<(() => void) | null> }) {
  const { history, files } = useVideos();
  const { online } = useOffline();
  const info = videoInfo(item.url)!;
  const [start] = useState(() => {
    const state = history.get(item.id);
    return state.watched ? 0 : state.position || info.start;
  });
  const [local, setLocal] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [fileError, setFileError] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const media = useRef<HTMLVideoElement>(null);
  // Finishing a download must not interrupt an active stream.
  const [preferLocal, setPreferLocal] = useState(() => files.has(item.id));
  const saved = files.has(item.id) && (preferLocal || !online || failed);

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
    if (!saved) {
      setLocal(undefined);
      return;
    }
    setPreferLocal(true);
    setFileError(false);
    let alive = true;
    let url: string | undefined;
    void files
      .file(item.id)
      .then((blob) => {
        if (!alive || !blob) return;
        url = URL.createObjectURL(blob);
        setLocal(url);
      })
      .catch(() => {
        if (alive) setFileError(true);
      });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [files, item.id, saved]);
  useEffect(() => {
    if (info.provider !== "youtube" || saved || !online) return;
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
  }, [history, item.id, info.provider, saved, online]);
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
  }, [local, item.id]);
  if (saved ? fileError : failed || !online)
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
  if (saved && !local) return <div className="watch-error">opening…</div>;
  if (local || info.provider === "file")
    return (
      <video
        ref={media}
        controls
        autoPlay
        playsInline
        src={local ?? item.url}
        onError={() => (local ? setFileError(true) : setFailed(true))}
        onLoadedMetadata={(e) => {
          const time = local ? history.get(item.id) : null;
          const from = time?.watched ? 0 : time?.position || start;
          if (from && from < e.currentTarget.duration) e.currentTarget.currentTime = from;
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
  const { history, files } = useVideos();
  const [item, setItem] = useState<Bookmark | null>();
  const stop = useRef<(() => void) | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    if (!initialized || !id) return;
    let alive = true;
    void Promise.all([
      getOfflineDb().then((db) => db.get("bookmarks", id)),
      online && !files.has(id)
        ? Promise.race([
            history.sync().catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 1500)),
          ])
        : null,
    ])
      .then(([b]) => {
        if (alive) setItem(b?.bucket === "videos" && videoInfo(b.url) ? b : null);
      })
      .catch(() => {
        if (alive) setItem(null);
      });
    return () => {
      alive = false;
    };
  }, [initialized, online, history, files, id, syncVersion]);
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
            <DownloadButton item={item} />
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
              {videoInfo(item.url)?.provider === "youtube" ? "YouTube" : new URL(item.url).hostname}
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

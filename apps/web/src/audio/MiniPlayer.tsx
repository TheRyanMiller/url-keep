import { RotateCcw, RotateCw, X } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { Link, type Location } from "react-router-dom";
import { useAuth, useOffline } from "../session";
import { Bars } from "../ui";
import { formatPlaybackTime, PlayButton } from "./AudioPlayer";
import {
  close,
  discard,
  getPlayback,
  pause,
  restore,
  showPicture,
  skip,
  SKIP_SECONDS,
  trackIdentity,
  usePlayback,
  usePlaybackTime,
  useDocked,
} from "./playback";

function Remaining({ duration }: { duration: number }) {
  const time = usePlaybackTime();
  return (
    <span aria-label="Time remaining" role="timer" className="article-audio-time mini-player-time">
      <span aria-hidden="true">−</span>{formatPlaybackTime(Math.max(0, duration - time))}
    </span>
  );
}

function Progress({ duration }: { duration: number }) {
  const time = usePlaybackTime();
  const progress = duration > 0 ? Math.min(100, Math.max(0, (time / duration) * 100)) : 0;
  return (
    <span
      aria-hidden="true"
      className="mini-player-progress"
      style={{ "--audio-progress": `${progress}%` } as CSSProperties}
    />
  );
}

/**
 * The app's player away from its article: what is playing, pause, and the way back. Mounted for
 * the whole signed-in app, it also ends playback when the reader or the recording goes away.
 */
export function MiniPlayer({ location }: { location: Location }) {
  const auth = useAuth();
  const offline = useOffline();
  const playback = usePlayback();
  const docked = useDocked();
  const track = playback.track;
  const shown = Boolean(track) && !docked;
  const userId = auth.user?.id;
  // The article's picture, once it is known and has loaded. Until then the tile holds its place.
  const [picture, setPicture] = useState<{ of: string; url: string; loaded: boolean } | null>(null);
  const bookmarkId = track?.bookmarkId;
  const image = picture && picture.of === bookmarkId ? picture : null;

  // Another reader's library must never inherit this one's player.
  useEffect(() => {
    if (!userId) return;
    restore(auth.client);
    return () => close(false);
  }, [auth.client, userId]);

  // Stop when the save was deleted or its article was replaced.
  useEffect(() => {
    if (!track || !offline.initialized) return;
    let current = true;
    void offline.manager
      .getArticle(track.bookmarkId)
      .then((article) => {
        if (!current || getPlayback().track !== track) return;
        const narration = article?.narration;
        if (
          !article ||
          article.id !== track.narration.article_id ||
          (narration && `${narration.id}:${narration.sha256}` !== trackIdentity(track))
        ) {
          discard();
          return;
        }
        const url = article.bookmark?.image_url;
        if (url) showPicture(track.bookmarkId, url);
        setPicture((shown) =>
          !url ? null : shown?.of === track.bookmarkId && shown.url === url ? shown : { of: track.bookmarkId, url, loaded: false },
        );
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [offline.initialized, offline.manager, offline.syncVersion, track]);

  // A video takes over the sound.
  const watching = location.pathname.startsWith("/watch/");
  useEffect(() => {
    if (watching) pause();
  }, [watching]);

  // Pages leave room so the bar never covers their last lines.
  useEffect(() => {
    document.documentElement.classList.toggle("has-mini-player", shown);
    return () => document.documentElement.classList.remove("has-mini-player");
  }, [shown]);

  if (!track || !shown) return null;
  return (
    <div aria-label="Article audio" className="mini-player" role="group">
      <div className="mini-player-bar">
        <span aria-hidden="true" className="mini-player-tile">
          {image?.loaded ? null : <Bars moving={playback.playing} />}
          {image ? (
            <img
              alt=""
              data-loaded={image.loaded || undefined}
              onError={() => setPicture(null)}
              onLoad={() => setPicture({ ...image, loaded: true })}
              referrerPolicy="no-referrer"
              src={image.url}
            />
          ) : null}
        </span>
        <span className="mini-player-copy">
          <Link
            aria-label={`Open ${track.title}`}
            className="mini-player-title"
            state={{ from: location.pathname + location.search }}
            to={`/read/${track.bookmarkId}`}
          >
            {track.title}
          </Link>
          <span className="mini-player-status">
            {image?.loaded ? <Bars moving={playback.playing} /> : null}
            <Remaining duration={playback.duration} />
          </span>
        </span>
        <span className="mini-player-transport">
          <button
            aria-label={`Skip back ${SKIP_SECONDS} seconds`}
            className="icon-button article-audio-skip-button"
            data-haptic="light"
            disabled={playback.status !== "ready"}
            onClick={() => skip(-SKIP_SECONDS)}
            type="button"
          >
            <RotateCcw aria-hidden="true" size={21} strokeWidth={1.8} />
            <span aria-hidden="true" className="article-audio-skip-label">
              {SKIP_SECONDS}
            </span>
          </button>
          <PlayButton playback={playback} />
          <button
            aria-label={`Skip forward ${SKIP_SECONDS} seconds`}
            className="icon-button article-audio-skip-button"
            data-haptic="light"
            disabled={playback.status !== "ready"}
            onClick={() => skip(SKIP_SECONDS)}
            type="button"
          >
            <RotateCw aria-hidden="true" size={21} strokeWidth={1.8} />
            <span aria-hidden="true" className="article-audio-skip-label">
              {SKIP_SECONDS}
            </span>
          </button>
        </span>
        <button
          aria-label="Close audio player"
          className="icon-button"
          data-haptic="light"
          onClick={() => close()}
          title="Close"
          type="button"
        >
          <X aria-hidden="true" size={19} strokeWidth={1.75} />
        </button>
        <Progress duration={playback.duration} />
      </div>
    </div>
  );
}

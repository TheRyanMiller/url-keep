import { X } from "lucide-react";
import { useEffect, type CSSProperties } from "react";
import { Link, type Location } from "react-router-dom";
import { useAuth, useOffline } from "../session";
import { formatPlaybackTime, PlayButton } from "./AudioPlayer";
import {
  close,
  discard,
  getPlayback,
  pause,
  restore,
  trackIdentity,
  usePlayback,
  usePlaybackTime,
  useDocked,
} from "./playback";

function Progress({ duration }: { duration: number }) {
  const time = usePlaybackTime();
  const progress = duration > 0 ? Math.min(100, Math.max(0, (time / duration) * 100)) : 0;
  return (
    <>
      <span
        aria-hidden="true"
        className="mini-player-progress"
        style={{ "--audio-progress": `${progress}%` } as CSSProperties}
      />
      <span aria-label="Time remaining" role="timer" className="article-audio-time mini-player-time">
        <span aria-hidden="true">−</span>{formatPlaybackTime(Math.max(0, duration - time))}
      </span>
    </>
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
        )
          discard();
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
        <PlayButton playback={playback} />
        <Link
          aria-label={`Open ${track.title}`}
          className="mini-player-title"
          state={{ from: location.pathname + location.search }}
          to={`/read/${track.bookmarkId}`}
        >
          {track.title}
        </Link>
        <Progress duration={playback.duration} />
        <button
          aria-label="Close audio player"
          className="icon-button"
          data-haptic="light"
          onClick={() => close()}
          title="Close"
          type="button"
        >
          <X aria-hidden="true" size={17} strokeWidth={1.8} />
        </button>
      </div>
    </div>
  );
}

import type { UrlKeepClient } from "@url-keep/api-client";
import type { ReadyNarrationSummary } from "@url-keep/shared";
import { AudioLines, CircleArrowDown, CircleCheck, Play, RefreshCw, X } from "lucide-react";
import { useContext, useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Bars } from "../ui";
import { AudioPlayer, SpeedControl } from "./AudioPlayer";
import { ReaderDockContext } from "./dock";
import { warmAudio } from "./offline-audio";
import {
  close,
  listen,
  trackIdentity,
  useDock,
  usePlayback,
  usePlaybackTime,
  type PlaybackFailure,
} from "./playback";
import { useArticleAudio, narrationIdentity, type AudioProps } from "./useArticleAudio";

export { MiniPlayer } from "./MiniPlayer";

/** Docked under the reader header when there is one, inline otherwise. */
function DockedPlayer({ id }: { id: string }) {
  const dock = useContext(ReaderDockContext);
  useDock();
  const player = <AudioPlayer id={id} />;
  return dock ? createPortal(player, dock) : player;
}

/**
 * The way into an article's recording: one strip under the byline. Its leading control says
 * what a tap will do, and the word beside it stays put.
 */
function ListenStrip({ lead, time, children }: { lead: ReactNode; time?: ReactNode; children?: ReactNode }) {
  return (
    <div className="listen-strip">
      {lead}
      <span className="listen-label">Listen</span>
      {time ? <span className="listen-time">{time}</span> : null}
      {children}
    </div>
  );
}

function minutes(seconds: number) {
  return `${Math.max(1, Math.round(seconds / 60))} min`;
}

function Remaining() {
  const { duration } = usePlayback();
  const time = usePlaybackTime();
  return <>{minutes(Math.max(0, duration - time))} left</>;
}

function ReadyAudio({
  client,
  bookmarkId,
  summary,
  title,
  artist,
  online,
  onUnavailable,
}: {
  client: UrlKeepClient;
  bookmarkId: string;
  summary: ReadyNarrationSummary;
  title: string;
  artist?: string | null;
  online: boolean;
  onUnavailable: (summary: ReadyNarrationSummary, failure: PlaybackFailure) => void;
}) {
  const playback = usePlayback();
  const playerId = useId();
  const identity = narrationIdentity(summary);
  const active = playback.track !== null && trackIdentity(playback.track) === identity;
  // Whether the recording is on this device. Unknown until checked.
  const [saved, setSaved] = useState<boolean | null>(null);

  // Opening the article brings its recording over, so a tap on Listen starts at once.
  useEffect(() => {
    let current = true;
    warmAudio(client, bookmarkId, summary).then(
      (ready) => current && setSaved(ready),
      () => current && setSaved(false),
    );
    return () => {
      current = false;
    };
  }, [bookmarkId, client, identity, online]);

  // The library listed a recording the server no longer has.
  const failure = active && playback.status === "failed" ? playback.failure : null;
  useEffect(() => {
    if (failure !== "missing" && failure !== "gone") return;
    close();
    onUnavailable(summary, failure);
  }, [failure, identity, onUnavailable]);

  if (!active && !online && saved === false) return null;
  return (
    <ListenStrip
      lead={
        active ? (
          <span aria-hidden="true" className="listen-tile">
            <Bars moving={playback.playing} />
          </span>
        ) : (
          <button
            aria-expanded={false}
            aria-label="Listen to article audio"
            aria-pressed={false}
            className="listen-play"
            data-haptic="light"
            onClick={() => listen({ bookmarkId, narration: summary, title, artist: artist ?? null }, client)}
            title="Listen"
            type="button"
          >
            <Play aria-hidden="true" fill="currentColor" size={14} strokeWidth={1} />
          </button>
        )
      }
      time={active ? <Remaining /> : minutes(summary.duration_ms / 1000)}
    >
      <span className="listen-side">
        {active ? null : <SpeedControl rate={playback.rate} />}
        {saved ? (
          <span className="listen-saved" title="Saved on this device">
            <CircleCheck aria-label="Saved on this device" role="img" size={18} strokeWidth={1.75} />
          </span>
        ) : saved === null && online ? (
          <span className="listen-saved shown-if-slow" title="Saving to this device">
            <CircleArrowDown aria-label="Saving to this device" role="img" size={18} strokeWidth={1.75} />
          </span>
        ) : null}
        {active ? (
          <button
            aria-controls={playerId}
            aria-expanded
            aria-label="Close audio player"
            aria-pressed
            className="icon-button"
            data-haptic="light"
            onClick={() => close()}
            title="Close audio player"
            type="button"
          >
            <X aria-hidden="true" size={19} strokeWidth={1.75} />
          </button>
        ) : null}
      </span>
      {active ? <DockedPlayer id={playerId} /> : null}
    </ListenStrip>
  );
}

export function ArticleAudio(props: AudioProps) {
  const { artist, title, client, bookmarkId } = props;
  const { view, online, startStatusWork, requestNarration, reportUnavailable } = useArticleAudio(props);
  if (view.kind === "ready") {
    return (
      <ReadyAudio
        artist={artist}
        bookmarkId={bookmarkId}
        client={client}
        key={narrationIdentity(view.summary)}
        onUnavailable={reportUnavailable}
        online={online}
        summary={view.summary}
        title={title}
      />
    );
  }

  if (view.kind === "pending" || view.kind === "checking") {
    if (!online) return null;
    return (
      <ListenStrip
        lead={
          <button
            aria-busy="true"
            aria-label={view.kind === "pending" ? "Preparing article audio" : "Checking article audio"}
            className="listen-play is-quiet"
            disabled
            type="button"
          >
            <span aria-hidden="true" className="spinner" />
          </button>
        }
      >
        <span className="article-audio-label" role="status">
          {view.kind === "pending" ? "Preparing audio…" : "Checking audio…"}
        </span>
      </ListenStrip>
    );
  }

  if (view.kind === "check-failed") {
    if (!online) return null;
    return (
      <ListenStrip
        lead={
          <button
            aria-label="Retry checking article audio"
            className="listen-play is-quiet"
            onClick={() => startStatusWork()}
            title="Retry checking article audio"
            type="button"
          >
            <RefreshCw aria-hidden="true" size={15} strokeWidth={1.8} />
          </button>
        }
      >
        <span className="article-audio-label" role="status">
          Retry checking
        </span>
      </ListenStrip>
    );
  }

  if (view.kind === "generation-failed") {
    // Nothing to offer: say why once, and leave the article to itself.
    if (!view.retryable || !online)
      return (
        <span>
          <span className="article-audio-label" role="status" title={view.message}>
            {view.message}
          </span>
        </span>
      );
    return (
      <ListenStrip
        lead={
          <button
            aria-label="Retry generating article audio"
            className="listen-play is-quiet"
            onClick={() => void requestNarration(view.retryMode === "retry")}
            title="Retry generating audio"
            type="button"
          >
            <RefreshCw aria-hidden="true" size={15} strokeWidth={1.8} />
          </button>
        }
      >
        <span className="article-audio-label" role="status" title={view.message}>
          Retry generating audio
        </span>
      </ListenStrip>
    );
  }

  if (!online) return null;
  return (
    <ListenStrip
      lead={
        <button
          aria-label="Generate article audio"
          className="listen-play is-quiet"
          data-haptic="light"
          onClick={() => void requestNarration(false)}
          title="Generate audio"
          type="button"
        >
          <AudioLines aria-hidden="true" size={16} strokeWidth={1.8} />
        </button>
      }
    />
  );
}

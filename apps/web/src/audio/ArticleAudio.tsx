import type { UrlKeepClient } from "@url-keep/api-client";
import type { ReadyNarrationSummary } from "@url-keep/shared";
import { RefreshCw, Volume2, X } from "lucide-react";
import { useContext, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { AudioPlayer } from "./AudioPlayer";
import { ReaderDockContext } from "./dock";
import { warmAudio } from "./offline-audio";
import { close, listen, trackIdentity, useDock, usePlayback, type PlaybackFailure } from "./playback";
import { useArticleAudio, narrationIdentity, type AudioProps } from "./useArticleAudio";

export { MiniPlayer } from "./MiniPlayer";

/** Docked under the reader header when there is one, inline otherwise. */
function DockedPlayer({ id }: { id: string }) {
  const dock = useContext(ReaderDockContext);
  useDock();
  const player = <AudioPlayer id={id} />;
  return dock ? createPortal(player, dock) : player;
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

  if (!active && !online && saved === false) return <span className="article-audio-control" />;
  return (
    <span className="article-audio-control">
      <button
        aria-controls={active ? playerId : undefined}
        aria-expanded={active}
        aria-label={active ? "Close audio player" : "Listen to article audio"}
        aria-pressed={active}
        className="icon-button article-audio-button-ready"
        data-haptic="light"
        onClick={() => {
          if (active) close();
          else listen({ bookmarkId, narration: summary, title, artist: artist ?? null }, client);
        }}
        title={active ? "Close audio player" : "Listen"}
        type="button"
      >
        {active ? (
          <X aria-hidden="true" size={19} strokeWidth={1.8} />
        ) : (
          <Volume2 aria-hidden="true" size={17} strokeWidth={1.8} />
        )}
      </button>
      {active ? <DockedPlayer id={playerId} /> : null}
    </span>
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
      <span className="article-audio-control">
        <button
          aria-busy="true"
          aria-label={view.kind === "pending" ? "Preparing article audio" : "Checking article audio"}
          className="icon-button"
          disabled
          type="button"
        >
          <span aria-hidden="true" className="spinner" />
        </button>
        <span className="article-audio-label" role="status">
          {view.kind === "pending" ? "Preparing audio…" : "Checking audio…"}
        </span>
      </span>
    );
  }

  if (view.kind === "check-failed") {
    if (!online) return null;
    return (
      <span className="article-audio-control">
        <button
          aria-label="Retry checking article audio"
          className="icon-button"
          onClick={() => startStatusWork()}
          title="Retry checking article audio"
          type="button"
        >
          <RefreshCw aria-hidden="true" size={16} strokeWidth={1.8} />
        </button>
        <span className="article-audio-label" role="status">
          Retry checking
        </span>
      </span>
    );
  }

  if (view.kind === "generation-failed") {
    return (
      <span className="article-audio-control">
        {view.retryable && online ? (
          <button
            aria-label="Retry generating article audio"
            className="icon-button"
            onClick={() => void requestNarration(view.retryMode === "retry")}
            title="Retry generating audio"
            type="button"
          >
            <RefreshCw aria-hidden="true" size={16} strokeWidth={1.8} />
          </button>
        ) : null}
        <span className="article-audio-label" role="status" title={view.message}>
          {view.retryable && online ? "Retry generating audio" : view.message}
        </span>
      </span>
    );
  }

  return (
    <span className="article-audio-control">
      {online ? (
        <button
          aria-label="Generate article audio"
          className="icon-button"
          data-haptic="light"
          onClick={() => void requestNarration(false)}
          title="Generate audio"
          type="button"
        >
          <Volume2 aria-hidden="true" size={17} strokeWidth={1.8} />
        </button>
      ) : null}
    </span>
  );
}

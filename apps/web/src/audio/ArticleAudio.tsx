import type { UrlKeepClient } from "@url-keep/api-client";
import type { ReadyNarrationSummary } from "@url-keep/shared";
import { AudioLines, CircleArrowDown, CloudCheck, RefreshCw } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Bars } from "../ui";
import { AudioPlayer, formatPlaybackTime, PlaySymbol, SpeedControl } from "./AudioPlayer";
import { warmAudio } from "./offline-audio";
import {
  close,
  listen,
  toggle,
  trackIdentity,
  useDock,
  usePlayback,
  usePlaybackTime,
  type PlaybackFailure,
} from "./playback";
import { useArticleAudio, narrationIdentity, type AudioProps } from "./useArticleAudio";

import "./player.css";

export { MiniPlayer } from "./MiniPlayer";

function DockedPlayer({ id }: { id: string }) {
  useDock();
  return <AudioPlayer id={id} />;
}

function minutes(seconds: number) {
  return `${Math.max(1, Math.ceil(seconds / 60))} min`;
}

function Remaining() {
  const { duration, playing } = usePlayback();
  const time = usePlaybackTime();
  return (
    <>
      <Bars moving={playing} />
      <span className="visually-hidden">Time remaining </span>
      <span><span aria-hidden="true">−</span>{formatPlaybackTime(Math.max(0, duration - time))}</span>
    </>
  );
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
  const playing = playback.playing || playback.starting;
  const action = failure ? "Retry" : playing ? "Pause" : "Resume";
  return (
    <>
      <div className="listen-strip">
        <div className="listen-main">
          <button
            aria-controls={active ? playerId : undefined}
            aria-describedby={playerId + "-time"}
            aria-label={active ? action + " narration" : "Listen to article audio"}
            className="listen-action"
            data-haptic="light"
            onClick={() => {
              if (active) toggle();
              else listen({ bookmarkId, narration: summary, title, artist: artist ?? null }, client);
            }}
            type="button"
          >
            <span className="listen-play" aria-hidden="true">
              {failure ? <RefreshCw size={16} /> : <PlaySymbol active={active && playing} />}
            </span>
            {active ? action : "Listen"}
          </button>
          <span className="listen-time" data-active={active} id={playerId + "-time"}>
            {active ? <Remaining /> : minutes(summary.duration_ms / 1000)}
          </span>
        </div>
        {active ? null : saved ? (
          <span className="listen-saved" title="Saved on this device">
            <CloudCheck aria-label="Saved on this device" role="img" size={17} />
          </span>
        ) : saved === null && online ? (
          <span className="listen-saved shown-if-slow" title="Saving to this device">
            <CircleArrowDown aria-label="Saving to this device" role="img" size={17} />
          </span>
        ) : null}
        {!active && <SpeedControl rate={playback.rate} />}
      </div>
      {active && <DockedPlayer id={playerId} />}
    </>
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

  if (view.kind === "generation-failed" && (!view.retryable || !online)) {
    return <p className="listen-message muted" role="status">{view.message}</p>;
  }
  if (!online) return null;
  if (view.kind === "pending" || view.kind === "checking") {
    return (
      <div className="listen-strip" role="status">
        <span className="listen-play is-quiet" aria-hidden="true"><span className="spinner" /></span>
        {view.kind === "pending" ? "Preparing audio…" : "Checking audio…"}
      </div>
    );
  }

  const checking = view.kind === "check-failed";
  const retry = view.kind === "generation-failed";
  const Icon = checking || retry ? RefreshCw : AudioLines;
  return (
    <>
      <div className="listen-strip">
        <button
          aria-label={checking ? "Retry checking article audio" : retry ? "Retry generating article audio" : "Generate article audio"}
          className="listen-action"
          data-haptic="light"
          onClick={() => {
            if (checking) startStatusWork();
            else void requestNarration(retry && view.retryMode === "retry");
          }}
          type="button"
        >
          <span className="listen-play is-quiet" aria-hidden="true"><Icon size={18} /></span>
          {checking ? "Retry checking" : retry ? "Retry generating audio" : "Generate audio"}
        </button>
      </div>
      {retry && <p className="listen-message muted" role="status">{view.message}</p>}
    </>
  );
}

import { useMenu } from "../ui";
import { Check, RefreshCw, X } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import {
  PLAYBACK_RATES,
  SKIP_SECONDS,
  close,
  seek,
  setRate,
  skip,
  toggle,
  usePlayback,
  usePlaybackTime,
  type Playback,
  type PlaybackRate,
} from "./playback";

export function formatPlaybackRate(rate: number) {
  return `${rate.toFixed(rate % 1 === 0 ? 0 : 2).replace(/0$/, "")}×`;
}

export function formatPlaybackTime(value: number) {
  if (!Number.isFinite(value) || value < 0) return "0:00";
  const totalSeconds = Math.floor(value);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

const FAILURES: Record<NonNullable<Playback["failure"]>, string> = {
  offline: "Audio wasn’t saved for offline use.",
  missing: "Article audio needs to be generated again.",
  gone: "Audio could not be loaded.",
  error: "Audio could not be played.",
};

/** Rotate the arrow alone. Each tap adds a turn, even halfway through the previous one. */
function SkipButton({ forward, ready }: { forward: boolean; ready: boolean }) {
  const [turns, setTurns] = useState(0);
  const direction = forward ? 1 : -1;
  const label = `Skip ${forward ? "forward" : "back"} ${SKIP_SECONDS} seconds`;
  return (
    <button
      aria-label={label}
      className="icon-button article-audio-skip-button"
      data-haptic="light"
      disabled={!ready}
      onClick={() => {
        skip(direction * SKIP_SECONDS);
        setTurns(value => value + direction);
      }}
      title={label}
      type="button"
    >
      <span aria-hidden="true" className="skip-arrow" style={{ transform: `rotate(${turns}turn)` }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 3h-2a9 9 0 1 0 6.36 2.64 M11.5 0.5 14 3 11.5 5.5" transform={forward ? undefined : "translate(24 0) scale(-1 1)"} />
        </svg>
      </span>
      <span aria-hidden="true" className="article-audio-skip-label">{SKIP_SECONDS}</span>
    </button>
  );
}

export function PlaySymbol({ active }: { active: boolean }) {
  return <span aria-hidden="true" className="play-symbol" data-active={active} />;
}

/** Play, pause, or try again. A ring around it shows a recording on its way. */
function PlayButton({ playback }: { playback: Playback }) {
  const { status, playing, starting, progress } = playback;
  const loading = status === "loading";
  const failed = status === "failed";
  // While a start is pending the button already offers the way to call it off.
  const active = playing || starting;
  const label = failed
    ? "Retry article audio"
    : loading && starting
      ? "Loading article audio"
      : active
        ? "Pause article audio"
        : "Play article audio";
  const ring = 2 * Math.PI * 16;
  return (
    <button
      aria-busy={loading || undefined}
      aria-label={label}
      className="article-audio-play"
      data-haptic="light"
      onClick={toggle}
      title={failed ? "Retry" : active ? "Pause" : "Play"}
      type="button"
    >
      {failed ? (
        <RefreshCw aria-hidden="true" size={16} strokeWidth={2} />
      ) : (
        <PlaySymbol active={active} />
      )}
      {loading ? (
        <svg
          aria-hidden="true"
          className={`article-audio-ring shown-if-slow${progress === null ? " article-audio-ring-waiting" : ""}`}
          viewBox="0 0 36 36"
        >
          <circle cx="18" cy="18" r="16" />
          <circle
            cx="18"
            cy="18"
            r="16"
            strokeDasharray={ring}
            strokeDashoffset={ring * (1 - (progress ?? 0.25))}
            transform="rotate(-90 18 18)"
          />
        </svg>
      ) : null}
    </button>
  );
}

export function Transport({ playback }: { playback: Playback }) {
  const ready = playback.status === "ready";
  return (
    <span className="article-audio-transport">
      <SkipButton forward={false} ready={ready} />
      <PlayButton playback={playback} />
      <SkipButton forward ready={ready} />
    </span>
  );
}

export function ClosePlayer() {
  return (
    <button
      aria-label="Close audio player"
      className="icon-button close-player"
      data-haptic="light"
      onClick={() => close()}
      title="Close audio player"
      type="button"
    >
      <X aria-hidden="true" size={18} />
    </button>
  );
}

function Timeline() {
  const { status, duration } = usePlayback();
  const time = usePlaybackTime();
  // While the thumb is held, the timeline shows where it would land. The player moves on release.
  const [scrub, setScrub] = useState<number | null>(null);
  const scrubRef = useRef<number | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const ready = status === "ready" && duration > 0;
  const shown = Math.min(scrub ?? time, duration);
  const length = formatPlaybackTime(duration);
  const progress = duration > 0 ? Math.min(100, Math.max(0, (shown / duration) * 100)) : 0;

  function preview(next: number | null) {
    scrubRef.current = next;
    setScrub(next);
  }

  function commit() {
    if (scrubRef.current === null) return;
    seek(scrubRef.current);
    preview(null);
  }

  // The browser's own "change" fires once a drag, a key press or an assistive adjustment is done.
  useEffect(() => {
    const element = input.current;
    element?.addEventListener("change", commit);
    return () => element?.removeEventListener("change", commit);
  }, []);

  // A touch anywhere on the track counts. Safari otherwise takes only a drag of the small thumb.
  function at(event: PointerEvent<HTMLInputElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * duration;
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const steps: Record<string, number> = {
      ArrowLeft: -5,
      ArrowDown: -5,
      ArrowRight: 5,
      ArrowUp: 5,
      PageDown: -30,
      PageUp: 30,
    };
    if (event.key in steps) skip(steps[event.key]);
    else if (event.key === "Home") seek(0);
    else if (event.key === "End") seek(duration);
    else return;
    event.preventDefault();
  }

  return (
    <span
      className="article-audio-timeline"
      style={{ "--audio-progress": `${progress}%`, "--time-width": `${length.length}ch` } as CSSProperties}
    >
      <span aria-hidden="true" className="article-audio-time">
        {formatPlaybackTime(shown)}
      </span>
      <input
        aria-label="Article audio position"
        aria-valuetext={`${formatPlaybackTime(shown)} of ${length}`}
        className="article-audio-seek"
        disabled={!ready}
        max={duration > 0 ? duration : 0}
        min="0"
        onBlur={commit}
        onChange={(event) => preview(Number(event.currentTarget.value))}
        onKeyDown={onKeyDown}
        onPointerCancel={() => preview(null)}
        onPointerDown={(event) => {
          if (event.pointerType === "mouse" || !ready) return;
          preview(at(event));
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // The drag still works while the finger stays on the track.
          }
        }}
        onPointerMove={(event) => {
          if (event.pointerType !== "mouse" && scrubRef.current !== null) preview(at(event));
        }}
        onPointerUp={commit}
        ref={input}
        step="1"
        type="range"
        value={duration > 0 ? shown : 0}
      />
      {scrub !== null && (
        <span className="scrub-preview article-audio-time" aria-hidden="true">{formatPlaybackTime(shown)}</span>
      )}
      <span aria-hidden="true" className="article-audio-time article-audio-duration">
        {length}
      </span>
    </span>
  );
}

export function SpeedControl({ rate }: { rate: PlaybackRate }) {
  const menu = useMenu<HTMLSpanElement>();

  return (
    <span className="article-audio-speed-control" ref={menu.container}>
      <button
        {...menu.button}
        aria-label={`Playback speed ${formatPlaybackRate(rate)}`}
        className="icon-button article-audio-speed-button"
        type="button"
      >
        {formatPlaybackRate(rate)}
      </button>
      {menu.open ? (
        <span {...menu.panel} aria-label="Playback speed" className="menu article-audio-speed-menu">
          {PLAYBACK_RATES.map((option) => (
            <button
              role="menuitemradio"
              aria-checked={option === rate}
              className="menu-item"
              data-haptic="selection"
              key={option}
              onClick={() => setRate(option)}
              type="button"
            >
              <span>{formatPlaybackRate(option)}</span>
              {option === rate ? <Check aria-hidden="true" size={13} strokeWidth={2} /> : null}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

/** Keep the controls in one place as the article scrolls. */
export function AudioPlayer({ id }: { id?: string }) {
  const playback = usePlayback();
  return (
    <div className="audio-dock">
      <div aria-label="Article audio player" className="article-audio-player" id={id} role="group">
        <Transport playback={playback} />
        <Timeline />
        <SpeedControl rate={playback.rate} />
        <ClosePlayer />
        {playback.status === "failed" && playback.failure ? (
          <span className="article-audio-playback-error" role="status">
            {FAILURES[playback.failure]}
          </span>
        ) : null}
      </div>
    </div>
  );
}

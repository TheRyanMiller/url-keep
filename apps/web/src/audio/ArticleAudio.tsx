import { RefreshCw, Volume2 } from "lucide-react";
import { AudioPlayer } from "./AudioPlayer";
import { useArticleAudio, narrationIdentity, type AudioProps } from "./useArticleAudio";

export function ArticleAudio(props: AudioProps) {
  const { artist, title, reveal = false } = props;
  const { view, online, loadReadyAudio, startStatusWork, requestNarration } = useArticleAudio(props);
  if (view.kind === "ready") {
    if (view.asset.kind === "loaded") {
      return (
        <AudioPlayer
          artist={artist}
          audioUrl={view.asset.audioUrl}
          identity={narrationIdentity(view.summary)}
          key={narrationIdentity(view.summary)}
          playOnMount={view.asset.playOnMount}
          reveal={reveal}
          title={title}
        />
      );
    }
    if (view.asset.kind === "loading") {
      return (
        <span className="article-audio-control">
          <button
            aria-busy="true"
            aria-label="Loading article audio"
            className="reader-toolbar-action"
            disabled
            type="button"
          >
            <span aria-hidden="true" className="article-audio-spinner" />
          </button>
          <span className="article-audio-label" role="status">
            Loading audio…
          </span>
        </span>
      );
    }
    if (view.asset.kind === "load-failed") {
      return (
        <span className="article-audio-control">
          {view.asset.retryable && online ? (
            <button
              aria-label="Retry loading article audio"
              className="reader-toolbar-action"
              onClick={() => void loadReadyAudio(view.summary, true)}
              title="Retry loading"
              type="button"
            >
              <RefreshCw aria-hidden="true" size={16} strokeWidth={1.8} />
            </button>
          ) : null}
          <span className="article-audio-label" role="status" title={view.asset.message}>
            {view.asset.retryable && online ? "Retry loading" : view.asset.message}
          </span>
        </span>
      );
    }
    return (
      <span className="article-audio-control">
        <button
          aria-label="Listen to article audio"
          className="reader-toolbar-action article-audio-button-ready"
          onClick={() => void loadReadyAudio(view.summary, true)}
          title="Listen"
          type="button"
        >
          <Volume2 aria-hidden="true" size={17} strokeWidth={1.8} />
        </button>
      </span>
    );
  }

  if (view.kind === "pending" || view.kind === "checking") {
    if (!online) return null;
    return (
      <span className="article-audio-control">
        <button
          aria-busy="true"
          aria-label={view.kind === "pending" ? "Preparing article audio" : "Checking article audio"}
          className="reader-toolbar-action"
          disabled
          type="button"
        >
          <span aria-hidden="true" className="article-audio-spinner" />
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
          className="reader-toolbar-action"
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
            className="reader-toolbar-action"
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
          className="reader-toolbar-action"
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

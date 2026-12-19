import { ApiError, type UrlKeepClient } from "@url-keep/api-client";
import type { Narration, ReadyNarrationSummary } from "@url-keep/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import type { PlaybackFailure } from "./playback";
import { audioProblem, type AudioProblem } from "./problems";

const POLL_DELAYS_MS = [5_000, 10_000, 15_000];

// Whether an article has a recording. Loading and playing one belongs to the app's player.
type NarrationView =
  | { kind: "checking"; problem?: AudioProblem }
  | { kind: "check-failed"; problem: AudioProblem }
  | { kind: "absent" }
  | { kind: "pending"; narrationId: string }
  | {
      kind: "generation-failed";
      problem: AudioProblem;
      retryable: boolean;
      retryMode: "request" | "retry";
    }
  | { kind: "ready"; summary: ReadyNarrationSummary; problem?: AudioProblem };

export function narrationIdentity(summary: ReadyNarrationSummary): string {
  return `${summary.id}:${summary.sha256}`;
}

function wait(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timeout);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timeout = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function readySummary(current: Narration, articleId: string): ReadyNarrationSummary {
  if (!current.audio) throw new Error("ready narration has no audio");
  return {
    id: current.id,
    article_id: articleId,
    ...current.audio,
  };
}

function statusWorkNeeded(view: NarrationView): boolean {
  return view.kind === "checking" || view.kind === "check-failed" || view.kind === "pending";
}

function documentIsVisible(): boolean {
  return document.visibilityState !== "hidden";
}

export type AudioProps = {
  client: UrlKeepClient;
  bookmarkId: string;
  articleId: string;
  initialNarration: ReadyNarrationSummary | null;
  title: string;
  artist?: string | null;
};
export function useArticleAudio({ client, bookmarkId, articleId, initialNarration }: AudioProps) {
  const online = useOnlineStatus();
  const initialView: NarrationView = initialNarration
    ? { kind: "ready", summary: initialNarration }
    : { kind: "checking" };
  const [view, setView] = useState<NarrationView>(initialView);
  const viewRef = useRef<NarrationView>(initialView);
  const onlineRef = useRef(online);
  const statusControllerRef = useRef<AbortController | null>(null);
  const mutationControllerRef = useRef<AbortController | null>(null);
  const rejectedReadyIdentitiesRef = useRef(new Set<string>());
  const resubmissionRef = useRef<{
    articleId: string;
    narrationId: string | null;
    used: boolean;
  }>({ articleId, narrationId: null, used: false });

  onlineRef.current = online;

  const commitView = useCallback((next: NarrationView) => {
    viewRef.current = next;
    setView(next);
  }, []);

  const adoptReady = useCallback(
    (summary: ReadyNarrationSummary) => {
      const identity = narrationIdentity(summary);
      const current = viewRef.current;
      if (current.kind === "ready" && narrationIdentity(current.summary) === identity) return;
      statusControllerRef.current?.abort();
      // A manifest recheck can return the very same missing recording.
      const problem = current.kind === "checking" && rejectedReadyIdentitiesRef.current.has(identity)
        ? current.problem : undefined;
      commitView({ kind: "ready", summary, problem });
    },
    [commitView],
  );

  const adoptNarration = useCallback(
    (current: Narration) => {
      if (current.status === "ready") {
        adoptReady(readySummary(current, articleId));
        return;
      }
      if (current.status === "failed") {
        commitView({
          kind: "generation-failed",
          problem: audioProblem("generate", current.error_code),
          retryable: current.retryable,
          retryMode: "retry",
        });
        return;
      }
      const guard = resubmissionRef.current;
      if (guard.narrationId && guard.narrationId !== current.id) {
        resubmissionRef.current = { articleId, narrationId: current.id, used: false };
      } else {
        guard.narrationId = current.id;
      }
      commitView({ kind: "pending", narrationId: current.id });
    },
    [adoptReady, articleId, commitView],
  );

  const startStatusWork = useCallback(
    (initialDelay = 0) => {
      if (!onlineRef.current || !documentIsVisible() || !statusWorkNeeded(viewRef.current)) return;
      statusControllerRef.current?.abort();
      const controller = new AbortController();
      statusControllerRef.current = controller;

      void (async () => {
        let attempt = 0;
        try {
          if (initialDelay > 0) await wait(initialDelay, controller.signal);
          while (!controller.signal.aborted && onlineRef.current && documentIsVisible()) {
            let response;
            try {
              response = await client.getNarration(bookmarkId, controller.signal);
            } catch (caught) {
              if (controller.signal.aborted) return;
              if (caught instanceof ApiError && caught.status === 404 && caught.code === "not_found") {
                const current = viewRef.current;
                const problem = current.kind === "checking" ? current.problem :
                  current.kind === "pending" ? audioProblem("check", caught) : undefined;
                commitView(problem
                  ? { kind: "generation-failed", problem, retryable: true, retryMode: "request" }
                  : { kind: "absent" });
                return;
              }
              if (caught instanceof ApiError && caught.code === "submission_required") {
                const guard = resubmissionRef.current;
                if (guard.articleId !== articleId || guard.used) {
                  commitView({ kind: "check-failed", problem: audioProblem("check", caught) });
                  return;
                }
                guard.used = true;
                response = await client.requestNarration(bookmarkId, controller.signal);
              } else {
                commitView({ kind: "check-failed", problem: audioProblem("check", caught) });
                return;
              }
            }
            if (controller.signal.aborted) return;
            adoptNarration(response.item);
            if (response.item.status !== "pending") return;
            await wait(POLL_DELAYS_MS[Math.min(attempt, POLL_DELAYS_MS.length - 1)], controller.signal);
            attempt += 1;
          }
        } catch (caught) {
          if (!controller.signal.aborted) commitView({ kind: "check-failed", problem: audioProblem("check", caught) });
        } finally {
          if (statusControllerRef.current === controller) statusControllerRef.current = null;
        }
      })();
    },
    [adoptNarration, articleId, bookmarkId, client, commitView],
  );

  const requestNarration = useCallback(
    async (retry: boolean) => {
      if (!onlineRef.current) return;
      mutationControllerRef.current?.abort();
      const controller = new AbortController();
      mutationControllerRef.current = controller;
      statusControllerRef.current?.abort();
      commitView({ kind: "pending", narrationId: "requesting" });
      try {
        const response = retry
          ? await client.retryNarration(bookmarkId, controller.signal)
          : await client.requestNarration(bookmarkId, controller.signal);
        if (controller.signal.aborted) return;
        resubmissionRef.current = {
          articleId,
          narrationId: response.item.id,
          used: true,
        };
        adoptNarration(response.item);
        if (response.item.status === "pending" && onlineRef.current && documentIsVisible())
          startStatusWork(POLL_DELAYS_MS[0]);
      } catch (caught) {
        if (!controller.signal.aborted) {
          commitView({
            kind: "generation-failed",
            problem: audioProblem("generate", caught),
            retryable: caught instanceof ApiError && (caught.retryable || caught.status === 0),
            retryMode: "request",
          });
        }
      } finally {
        if (mutationControllerRef.current === controller) mutationControllerRef.current = null;
      }
    },
    [adoptNarration, articleId, bookmarkId, client, commitView, startStatusWork],
  );

  // The player could not get a recording the library lists as ready.
  const reportUnavailable = useCallback(
    (summary: ReadyNarrationSummary, failure: PlaybackFailure, problem: AudioProblem) => {
      const current = viewRef.current;
      if (current.kind !== "ready" || narrationIdentity(current.summary) !== narrationIdentity(summary))
        return;
      if (failure === "missing") {
        rejectedReadyIdentitiesRef.current.add(narrationIdentity(summary));
        commitView({
          kind: "generation-failed",
          problem,
          retryable: true,
          retryMode: "retry",
        });
      } else if (failure === "gone") {
        rejectedReadyIdentitiesRef.current.add(narrationIdentity(summary));
        commitView({ kind: "checking", problem });
        if (onlineRef.current && documentIsVisible()) startStatusWork();
      }
    },
    [commitView, startStatusWork],
  );

  useEffect(() => {
    if (!initialNarration || initialNarration.article_id !== articleId) return;
    if (rejectedReadyIdentitiesRef.current.has(narrationIdentity(initialNarration))) return;
    adoptReady(initialNarration);
  }, [adoptReady, articleId, initialNarration]);

  useEffect(() => {
    if (!online) {
      statusControllerRef.current?.abort();
      return;
    }
    if (documentIsVisible() && statusWorkNeeded(viewRef.current)) startStatusWork();
  }, [online, startStatusWork]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (!documentIsVisible()) {
        statusControllerRef.current?.abort();
        return;
      }
      if (onlineRef.current && statusWorkNeeded(viewRef.current)) startStatusWork();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [startStatusWork]);

  useEffect(
    () => () => {
      statusControllerRef.current?.abort();
      mutationControllerRef.current?.abort();
    },
    [],
  );

  return { view, online, startStatusWork, requestNarration, reportUnavailable };
}

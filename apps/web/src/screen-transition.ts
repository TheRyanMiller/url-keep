import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Location } from "react-router-dom";

// How long the screen being left may stay up while the next one fetches what it shows first.
const HOLD_LIMIT = 300;
// A tap must never wait on a browser that is slow to start the transition.
const START_LIMIT = 100;

let holds = 0;
let release: (() => void) | undefined;

/** While `busy`, a screen that is opening asks the one being left to stay up a moment longer. */
export function useTransitionHold(busy: boolean) {
  useLayoutEffect(() => {
    if (!busy) return;
    holds += 1;
    return () => {
      holds -= 1;
      // Checked after the commit, so a hold added by the same update still counts.
      queueMicrotask(() => {
        if (!holds) release?.();
      });
    };
  }, [busy]);
}

/** A Suspense fallback that holds the transition instead of showing a placeholder. */
export function TransitionHold() {
  useTransitionHold(true);
  return null;
}

function settled() {
  if (!holds) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => {
      window.clearTimeout(timer);
      release = undefined;
      resolve();
    };
    const timer = window.setTimeout(finish, HOLD_LIMIT);
    release = finish;
  });
}

/**
 * The location the routes should render. It follows the address bar at once, except when the
 * screen changes: the screen being left then stays up until the next one has its content, and
 * the two cross-fade (see ::view-transition in styles.css). Without that, each screen opens
 * empty for a few frames and its content and scroll position jump in afterwards.
 */
export function useShownLocation(location: Location, screenOf: (pathname: string) => string) {
  const [shown, setShown] = useState(location);
  const latest = useRef(location);
  const waiting = useRef(false);
  const animatedByBrowser = useRef(false);
  const changing = screenOf(shown.pathname) !== screenOf(location.pathname);
  if (shown !== location && !changing) setShown(location);

  useEffect(() => {
    // An edge swipe has already animated the move. Animating again would replay the old screen.
    const onPop = (event: PopStateEvent) => {
      animatedByBrowser.current = event.hasUAVisualTransition === true;
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useLayoutEffect(() => {
    latest.current = location;
    const animated = animatedByBrowser.current;
    animatedByBrowser.current = false;
    // A transition that has not swapped screens yet will pick up the latest location itself.
    if (!changing || waiting.current) return;
    if (animated || document.hidden || !document.startViewTransition) {
      setShown(location);
      return;
    }
    waiting.current = true;
    let swapped = false;
    const transition = document.startViewTransition(async () => {
      swapped = true;
      waiting.current = false;
      flushSync(() => setShown(latest.current));
      await settled();
    });
    // A transition that is cut short rejects these. The screen has still changed.
    transition.ready.catch(() => {});
    transition.finished.catch(() => {});
    window.setTimeout(() => {
      if (!swapped) transition.skipTransition();
    }, START_LIMIT);
  }, [location]);

  return shown;
}

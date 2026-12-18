import { createContext, useContext, useEffect, useReducer, useState, type ReactNode } from "react";
import { useAuth, useOffline } from "../session";
import { WatchHistory } from "./progress";

const context = createContext<{ history: WatchHistory } | null>(null);
export function useVideos() {
  const value = useContext(context);
  if (!value) throw new Error("No video library");
  return value;
}
export function Videos({ children }: { children: ReactNode }) {
  const { client, user, verify } = useAuth();
  const { online, initialized, syncVersion, manager } = useOffline();
  const [, changed] = useReducer((x) => x + 1, 0);
  const [history] = useState(() => new WatchHistory(client, changed));
  useEffect(() => {
    if (!user || !initialized) return;
    let active = true;
    let timer: number | undefined;
    // Checkpoints have a separate cursor. A library with no new bookmarks can still change.
    const sync = () => {
      if (!active || document.hidden) return;
      void verify().then(() => { if (active) return history.sync(); }).catch(() => {});
    };
    void manager
      .getBookmarks()
      .then((items) => {
        if (!active) return;
        const ids = new Set(
          items.filter((item) => item.bucket === "videos").map((item) => item.id),
        );
        history.reconcile(ids);
        if (online && ids.size) {
          sync();
          document.addEventListener("visibilitychange", sync);
          timer = window.setInterval(sync, 60000);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [online, user, initialized, manager, syncVersion, history, verify]);
  return <context.Provider value={{ history }}>{children}</context.Provider>;
}

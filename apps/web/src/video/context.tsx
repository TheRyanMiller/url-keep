import { createContext, useContext, useEffect, useMemo, useReducer, useState, type ReactNode } from "react";
import { useAuth, useOffline } from "../session";
import { WatchHistory } from "./progress";

const context = createContext<{ history: WatchHistory; version: number } | null>(null);
export function useVideos() {
  const value = useContext(context);
  if (!value) throw new Error("No video library");
  return value;
}
export function Videos({ children }: { children: ReactNode }) {
  const { client, user, verify } = useAuth();
  const { online, initialized, syncVersion, manager } = useOffline();
  const [version, changed] = useReducer((x) => x + 1, 0);
  const [history] = useState(() => new WatchHistory(client, changed));
  const value = useMemo(() => ({ history, version }), [history, version]);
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
      .getLibrary()
      .then(({ items, state, pending }) => {
        if (!active) return;
        const ids = new Set<string>();
        for (const item of items) if (item.bucket === "videos") ids.add(item.id);
        const hasVideos = ids.size > 0;
        // Only a complete list can confirm a removal. A pending delete can still conflict,
        // and a later page can contain a checkpoint already read from the server.
        if (state && !state.initial) {
          for (const item of pending) if (item.kind === "delete") ids.add(item.id);
          history.reconcile(ids);
        }
        if (online && hasVideos) {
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
  return <context.Provider value={value}>{children}</context.Provider>;
}

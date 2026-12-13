import { createContext, useContext, useEffect, useReducer, useState, type ReactNode } from "react";
import { useAuth, useOffline } from "../session";
import { WatchHistory } from "./progress";
import { VideoFiles } from "./files";

const context = createContext<{ history: WatchHistory; files: VideoFiles } | null>(null);
export function useVideos() {
  const value = useContext(context);
  if (!value) throw new Error("No video library");
  return value;
}
export function Videos({ children }: { children: ReactNode }) {
  const { client, user } = useAuth();
  const { online, initialized, syncVersion, manager } = useOffline();
  const [, changed] = useReducer((x) => x + 1, 0);
  const [history] = useState(() => new WatchHistory(client, changed));
  const [files] = useState(() => new VideoFiles(client, changed));
  useEffect(() => {
    if (!user || !initialized) return;
    let active = true;
    void manager
      .getBookmarks()
      .then((items) => {
        if (!active) return;
        const ids = new Set(
          items.filter((item) => item.bucket === "videos").map((item) => item.id),
        );
        history.reconcile(ids);
        if (online && ids.size) void history.sync().catch(() => {});
        return files.reconcile(items);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [online, user, initialized, manager, syncVersion, history, files]);
  useEffect(() => () => files.cancel(), [files]);
  return <context.Provider value={{ history, files }}>{children}</context.Provider>;
}

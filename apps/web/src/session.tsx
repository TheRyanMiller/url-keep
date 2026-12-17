import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ApiError } from "@url-keep/api-client";
import { useOnlineStatus } from "./hooks/useOnlineStatus";
import { activeScope } from "./offline/db";
import { SyncManager } from "./offline/sync";
import { useAuth } from "./identity";
export { useAuth, AuthProvider } from "./identity";
export const API_ORIGIN = location.origin;

type OfflineState = {
  coverage: { stored: number; total: number } | null;
  full: boolean;
  setFull: (enabled: boolean) => void;
  online: boolean;
  initialized: boolean;
  syncVersion: number;
  manager: SyncManager;
  refresh: (force?: boolean) => Promise<void>;
  setShareUrl: (bookmarkId: string, articleId: string | null, shareUrl: string | null) => Promise<void>;
};

const OfflineContext = createContext<OfflineState | null>(null);
export function useOffline() {
  const value = useContext(OfflineContext);
  if (!value) {
    throw new Error("OfflineContext not found");
  }
  return value;
}

export function OfflineProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const connected = useOnlineStatus();
  const [initialized, setInitialized] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);
  const [failure, setFailure] = useState<"offline" | "sync" | null>(null);
  const online = connected && failure !== "offline";
  const [partial, setPartial] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);

  const key = "download-all:" + activeScope();
  const [full, changeFull] = useState(() => {
    try {
      return localStorage.getItem(key) === "true";
    } catch {
      return false;
    }
  });
  const [coverage, setCoverage] = useState<OfflineState["coverage"]>(null);
  const audio = auth.instance.capabilities.narration;
  const manager = useMemo(
    () => new SyncManager(auth.client, setPartial, full, setCoverage, audio),
    [auth.client, audio],
  );
  const setFull = useCallback(
    (enabled: boolean) => {
      changeFull(enabled);
      try {
        localStorage.setItem(key, String(enabled));
      } catch {}
      manager.setFullLibrary(enabled);
    },
    [key, manager],
  );

  useEffect(() => {
    setInitialized(false);
  }, [manager]);

  useEffect(() => {
    const workers = "serviceWorker" in navigator ? navigator.serviceWorker : null;
    const key = activeScope();
    const keepAudioControls = () =>
      void workers?.ready.then((reg) => {
        if (key === activeScope()) reg.active?.postMessage("cache-audio-controls");
      });
    if (auth.user && audio) {
      keepAudioControls();
      // An update starts over with an empty store. Fill it while this page can still reach the server.
      workers?.addEventListener("controllerchange", keepAudioControls);
      void import("./audio/offline-audio")
        .then((mod) => (key === activeScope() ? mod.auditOfflineAudio() : undefined))
        .catch(() => {});
    }
    const onBlocked = (event: Event) => {
      setBlocked((event as CustomEvent<string>).detail ?? "Close other URL Keep tabs, then reload.");
    };
    window.addEventListener("url-keep:database-blocked", onBlocked);
    return () => {
      workers?.removeEventListener("controllerchange", keepAudioControls);
      window.removeEventListener("url-keep:database-blocked", onBlocked);
    };
  }, []);

  const refresh = useCallback(
    async (afterMutation = false) => {
      if (!auth.user) return;
      if (!connected) return manager.reportCoverage();
      try {
        if (afterMutation) await manager.syncAfterMutation();
        else await manager.syncOnce();
        setSyncVersion((version) => version + 1);
        setFailure(null);
      } catch (error) {
        setFailure(error instanceof ApiError && error.status === 0 ? "offline" : "sync");
        await manager.reportCoverage();
      }
    },
    [manager, auth.user, connected],
  );

  // A reader link made or turned off here shows at once, even if the sync that follows fails.
  // That sync, or a later one, replaces it with what the server has.
  const setShareUrl = useCallback(
    async (bookmarkId: string, articleId: string | null, shareUrl: string | null) => {
      await manager.setShareUrl(bookmarkId, articleId, shareUrl).catch(() => {});
      setSyncVersion((version) => version + 1);
      await refresh(true);
    },
    [manager, refresh],
  );

  useEffect(() => {
    let active = true;
    void refresh().finally(() => {
      if (active) setInitialized(true);
    });
    // A save in another app can land seconds after the last foreground sync.
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = auth.user && connected ? window.setInterval(onVisible, 60000) : undefined;
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      active = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const problem =
    failure === "offline"
      ? "server unavailable · reading offline"
      : failure === "sync"
        ? "couldn’t sync your list"
        : partial
          ? "some saved items couldn’t download"
          : null;
  const notice = blocked || (auth.user && connected && problem);

  const value = useMemo<OfflineState>(
    () => ({
      online,
      coverage,
      full,
      setFull,
      initialized,
      syncVersion,
      manager,
      refresh,
      setShareUrl,
    }),
    [online, coverage, full, setFull, initialized, syncVersion, manager, refresh, setShareUrl],
  );

  return (
    <OfflineContext.Provider value={value}>
      {notice && (
        <div className="sync-notice" role="alert">
          {notice}
          <button
            className="text-action"
            onClick={blocked ? () => location.reload() : () => void refresh()}
            type="button"
          >
            {blocked ? "reload" : "retry"}
          </button>
        </div>
      )}
      {children}
    </OfflineContext.Provider>
  );
}

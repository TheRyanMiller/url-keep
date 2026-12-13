import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useOnlineStatus } from "./hooks/useOnlineStatus";
import { activeScope } from "./offline/db";
import { SyncManager } from "./offline/sync";
import { useAuth } from "./identity";
export { useAuth, AuthProvider } from "./identity";
export const API_ORIGIN = location.origin;

type OfflineState = {
  coverage: { stored: number; total: number };
  full: boolean;
  setFull: (enabled: boolean) => void;
  online: boolean;
  initialized: boolean;
  syncVersion: number;
  manager: SyncManager;
  refresh: (force?: boolean) => Promise<void>;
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
  const online = useOnlineStatus();
  const [initialized, setInitialized] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);
  const [syncFailed, setSyncFailed] = useState(false);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);

  const key = "download-all:" + activeScope();
  const [full, changeFull] = useState(() => {
    try {
      return localStorage.getItem(key) === "true";
    } catch {
      return false;
    }
  });
  const [coverage, setCoverage] = useState({ stored: 0, total: 0 });
  const audio = auth.instance.capabilities.narration;
  const manager = useMemo(
    () =>
      new SyncManager(
        auth.client,
        (partial) =>
          setStorageNotice(partial ? "Some articles couldn’t download. Retry in settings." : null),
        full,
        (stored, total) => setCoverage({ stored, total }),
        audio,
      ),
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
    if (auth.user && audio) {
      const key = activeScope();
      if ("serviceWorker" in navigator) {
        void navigator.serviceWorker.ready.then((reg) => {
          if (key === activeScope()) reg.active?.postMessage("cache-audio-controls");
        });
      }
      void import("./audio/offline-audio")
        .then((mod) => (key === activeScope() ? mod.auditOfflineAudio() : undefined))
        .catch(() => {});
    }
    const onBlocked = (event: Event) => {
      setStorageNotice(
        (event as CustomEvent<string>).detail ?? "Close other URL Keep tabs, then reload.",
      );
    };
    window.addEventListener("url-keep:database-blocked", onBlocked);
    return () => window.removeEventListener("url-keep:database-blocked", onBlocked);
  }, []);

  const refresh = useCallback(
    async (afterMutation = false) => {
      if (!auth.user || !online) return;
      try {
        if (afterMutation) await manager.syncAfterMutation();
        else await manager.syncOnce();
        setSyncVersion((version) => version + 1);
        setSyncFailed(false);
      } catch {
        setSyncFailed(true);
      }
    },
    [manager, auth.user, online],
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
    const timer = auth.user && online ? window.setInterval(onVisible, 60000) : undefined;
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      active = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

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
    }),
    [online, coverage, full, setFull, initialized, syncVersion, manager, refresh],
  );

  return (
    <OfflineContext.Provider value={value}>
      {syncFailed && auth.user && online ? (
        <div className="sync-warning" role="alert">
          couldn’t sync your list.{" "}
          <button className="text-action" onClick={() => void refresh()}>
            retry
          </button>
        </div>
      ) : null}
      {storageNotice ? (
        <div className="app-notice" role="alert">
          {storageNotice}
        </div>
      ) : null}
      {children}
    </OfflineContext.Provider>
  );
}

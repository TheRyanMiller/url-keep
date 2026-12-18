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
    () => new SyncManager(
      auth.client, setPartial, full,
      (next) => setCoverage(prev => prev?.stored === next.stored && prev.total === next.total ? prev : next),
      audio, () => setSyncVersion(version => version + 1),
    ),
    [auth.client, audio],
  );
  useEffect(() => manager.listen(), [manager]);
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
    if (!auth.user) return;
    let active = true;
    void manager.getLibrary().then(local => {
      if (active && local.state) setInitialized(true);
    }).catch(() => {});
    return () => { active = false; };
  }, [manager, auth.user]);

  // Counts belong to the local list. A slow verification or offline delete must never
  // leave Settings waiting for the next successful poll.
  useEffect(() => {
    if (auth.user) void manager.reportCoverage();
  }, [manager, auth.user, syncVersion]);

  useEffect(() => {
    const key = activeScope();
    if (auth.user && audio) {
      void import("./audio/offline-audio")
        .then((mod) => (key === activeScope() ? mod.auditOfflineAudio() : undefined))
        .catch(() => {});
    }
    const onBlocked = (event: Event) => {
      setBlocked((event as CustomEvent<string>).detail ?? "Close other URL Keep tabs, then reload.");
    };
    window.addEventListener("url-keep:database-blocked", onBlocked);
    return () => {
      window.removeEventListener("url-keep:database-blocked", onBlocked);
    };
  }, [audio, auth.user]);

  const refresh = useCallback(
    async (afterMutation = false) => {
      if (!auth.user) return;
      if (!connected) return manager.reportCoverage();
      try {
        await auth.verify?.();
        if (afterMutation) await manager.syncAfterMutation();
        else await manager.syncOnce();
        setFailure(null);
      } catch (error) {
        setFailure(error instanceof ApiError && error.status === 0 ? "offline" : "sync");
        await manager.reportCoverage();
      }
    },
    [manager, auth.user, auth.verify, connected],
  );

  // A reader link made or turned off here shows at once, even if the sync that follows fails.
  // That sync, or a later one, replaces it with what the server has.
  const setShareUrl = useCallback(
    async (bookmarkId: string, articleId: string | null, shareUrl: string | null) => {
      await manager.setShareUrl(bookmarkId, articleId, shareUrl).catch(() => {});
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

  // Phones can announce connectivity a little before the first request can get through.
  // Retry briefly, then leave sustained outages to foreground and minute checks.
  useEffect(() => {
    if (!auth.user || !connected || failure !== "offline") return;
    const timers = [1200, 5000, 15000].map(delay => window.setTimeout(() => {
      if (document.visibilityState === "visible") void refresh();
    }, delay));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [connected, failure, refresh, auth.user]);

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

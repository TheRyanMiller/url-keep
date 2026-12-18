import { ApiError, UrlKeepClient } from "@url-keep/api-client";
import { instanceSchema, userSchema, type Instance, type User } from "@url-keep/shared";
import { RefreshCw, ServerOff, WifiOff } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { activeScope, bindPrivateStorage, clearDetachedStorage, storageScope } from "./offline/db";
import { Unavailable } from "./ui";

const sessionKey = "url-keep:reader";
type Identity = { instance: Instance; user: User | null };
type Session = Identity & { client: UrlKeepClient; controller: AbortController; verify: () => Promise<void> };
type AuthState = Identity & {
  client: UrlKeepClient;
  verify: () => Promise<void>;
  setSession: (user: User) => Promise<void>;
  logout: () => Promise<void>;
};
const AuthContext = createContext<AuthState | null>(null);
export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("Missing authentication provider");
  return value;
}

function cached(): Identity | null {
  try {
    const saved = JSON.parse(localStorage.getItem(sessionKey) ?? "null");
    return (
      saved && {
        instance: instanceSchema.parse(saved.instance),
        user: saved.user ? userSchema.parse(saved.user) : null,
      }
    );
  } catch {
    return null;
  }
}

const browser = (signal?: AbortSignal, userId?: string, onUnauthorized?: () => void) =>
  new UrlKeepClient({ baseUrl: "/api", browser: true, signal, userId, onUnauthorized });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Session | null>(null);
  const [failure, setFailure] = useState<"connection" | ApiError>();
  function activate(identity: Identity, reason?: "restored" | "expired") {
    const { instance, user } = identity;
    const previous = cached();
    const old =
      activeScope() ??
      (previous?.user ? storageScope(location.origin, previous.instance, previous.user.id) : null);
    const key = user ? storageScope(location.origin, instance, user.id) : null;
    bindPrivateStorage(key);
    try {
      localStorage.setItem(sessionKey, JSON.stringify(identity));
    } catch {}
    if (old && old !== key) clearDetachedStorage(old, reason === "expired");
    const controller = new AbortController();
    const client = browser(controller.signal, user?.id, () => {
      if (controller.signal.aborted) return;
      controller.abort();
      activate({ instance, user: null }, "expired");
    });
    // Local reads need no round trip. Only synchronize a restored session after verifying it.
    // A failed connection leaves this check pending for the next retry or reconnect.
    let verified = reason !== "restored";
    let checking: Promise<void> | undefined;
    async function verify() {
      controller.signal.throwIfAborted();
      if (verified || !user) return;
      checking ??= Promise.all([client.instance(), client.me()]).then(([next, me]) => {
        controller.signal.throwIfAborted();
        if (next.setup_required || next.id !== instance.id || next.epoch !== instance.epoch || user.id !== me.user.id) {
          controller.abort();
          activate({ instance: next, user: null });
          throw new Error("Library changed");
        }
        verified = true;
        const updated = { instance: next, user: me.user };
        if (JSON.stringify(identity) !== JSON.stringify(updated)) {
          try { localStorage.setItem(sessionKey, JSON.stringify(updated)); } catch {}
          setState({ ...updated, client, controller, verify });
        }
      }).finally(() => { checking = undefined; });
      return checking;
    }
    setState({ ...identity, client, controller, verify });
    return controller;
  }
  // A reconnect can arrive as soon as the error screen is visible.
  useLayoutEffect(() => {
    if (failure !== "connection") return;
    const retry = () => setFailure(undefined);
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [failure]);
  useEffect(() => {
    if (failure) return;
    const saved = cached();
    if (saved && (saved.user || !navigator.onLine)) {
      const controller = activate(saved, "restored");
      return () => controller.abort();
    }
    const controller = new AbortController();
    void browser(controller.signal).instance()
      .then((instance) => {
        if (!controller.signal.aborted) activate({ instance, user: null });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFailure(error instanceof ApiError && error.code === "incompatible" ? error : "connection");
      });
    return () => controller.abort();
  }, [failure]);
  useEffect(() => {
    if (!state) return;
    function changed(e: StorageEvent) {
      if (e.key !== sessionKey && e.key !== null) return;
      state?.controller.abort();
      bindPrivateStorage(null);
      location.reload();
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [state]);

  if (!state)
    return (
      <main className="page app-status">
        {failure ? (
          <Unavailable
            icon={failure === "connection" ? WifiOff : ServerOff}
            title={failure === "connection" ? "Can’t reach URL Keep" : "Incompatible server"}
          >
            {failure !== "connection" && <p>{failure.message}</p>}
            <button className="button button-secondary" onClick={() => setFailure(undefined)} type="button">
              <RefreshCw aria-hidden="true" size={16} /> Try again
            </button>
          </Unavailable>
        ) : (
          <p className="shown-if-slow" role="status">Opening library…</p>
        )}
      </main>
    );
  const { instance, user, client, controller } = state;
  async function setSession(user: User) {
    // The server may have been restored while the login page was open.
    const current = await client.instance();
    controller.signal.throwIfAborted();
    controller.abort();
    activate({ instance: current, user });
  }
  async function logout() {
    controller.abort();
    activate({ instance, user: null });
    await browser(undefined, user?.id)
      .logout()
      .catch(() => {});
  }

  return (
    <AuthContext.Provider
      key={activeScope() ?? "public"}
      value={{ instance, user, client, setSession, logout, verify: state.verify }}
    >
      {children}
    </AuthContext.Provider>
  );
}

import { ApiError, UrlKeepClient } from "@url-keep/api-client";
import { instanceSchema, userSchema, type Instance, type User } from "@url-keep/shared";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { clearVideos } from "./video/files";
import { activeScope, bindPrivateStorage, clearDetachedStorage, storageScope } from "./offline/db";

const sessionKey = "url-keep:reader";
type Identity = { instance: Instance; user: User | null };
type Session = Identity & { client: UrlKeepClient; controller: AbortController };
type AuthState = Identity & {
  client: UrlKeepClient;
  setSession: (user: User) => void;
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

async function identify(signal: AbortSignal): Promise<Identity> {
  const previous = cached();
  if (!navigator.onLine && previous) return previous;
  const client = browser(signal);
  let instance: Instance;
  try {
    instance = await client.instance();
  } catch (error) {
    if (previous && error instanceof ApiError && error.status === 0) return previous;
    throw error;
  }
  // A local logout is final even when the server was unreachable.
  if (
    !previous?.user ||
    instance.setup_required ||
    previous.instance.id !== instance.id ||
    previous.instance.epoch !== instance.epoch
  )
    return { instance, user: null };
  try {
    const { user } = await client.me();
    return { instance, user: user.id === previous.user.id ? user : null };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return { instance, user: null };
    if (error instanceof ApiError && error.status === 0) return { instance, user: previous.user };
    throw error;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Session | null>(null);
  const [error, setError] = useState("");
  function activate(identity: Identity) {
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
    if (old && old !== key) {
      clearDetachedStorage(old);
      void clearVideos(old).catch(() => {});
    }
    const controller = new AbortController();
    const client = browser(controller.signal, user?.id, () => {
      if (controller.signal.aborted) return;
      controller.abort();
      activate({ instance, user: null });
    });
    setState({ ...identity, client, controller });
  }
  useEffect(() => {
    const controller = new AbortController();
    void identify(controller.signal)
      .then((identity) => {
        if (!controller.signal.aborted) activate(identity);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message || "Server unavailable");
      });
    return () => controller.abort();
  }, []);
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
      <main className="page app-status" role="status">
        {error ? (
          <>
            <p>{error}</p>
            <button className="text-action" onClick={() => location.reload()} type="button">
              retry
            </button>
          </>
        ) : (
          <p className="shown-if-slow">opening library…</p>
        )}
      </main>
    );
  const { instance, user, client, controller } = state;
  function setSession(user: User) {
    controller.abort();
    activate({ instance: { ...instance, setup_required: false }, user });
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
      value={{ instance, user, client, setSession, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

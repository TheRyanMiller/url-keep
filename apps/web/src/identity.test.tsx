// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { Profiler } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthProvider, OfflineProvider, useAuth, useOffline } from "./session";
import { activeScope, bindPrivateStorage, clearOfflineData, getOfflineDb, replaceOfflineManifest, storageScope } from "./offline/db";

const user = { email: "reader@example.test", owner: true, id: "reader" };
const instance = {
  id: "a".repeat(32), epoch: "b".repeat(32), setup_required: false, protocol: 1,
  capabilities: { narration: false, public_sharing: false, x_threads: true },
  limits: { capture_bytes: 5242880 },
};
const pending = { kind: "rename", id: "first", original: "Story", title: "New", queued: "2026-01-01" } as const;
const account = storageScope(location.origin, instance, user.id);
const me = {
  user,
  token_info: { id: "browser", name: "browser", current: true, kind: "web",
    created_at: "2026-01-01", expires_at: "2026-01-02", last_used_at: null },
};

function Status() {
  const { user, logout } = useAuth();
  const { initialized, online, coverage } = useOffline();
  if (!user) return <p>signed out</p>;
  return <>
    <p>{initialized ? "opened locally" : "opening"}</p>
    {coverage && <p>{coverage.stored} of {coverage.total} downloads</p>}
    <span>{online ? "connected" : "offline"}</span>
    <button onClick={() => void logout()}>sign out</button>
  </>;
}
function open() {
  return render(<AuthProvider><OfflineProvider><Status /></OfflineProvider></AuthProvider>);
}
const sessionKey = "url-keep:reader";
beforeEach(async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  localStorage.setItem(sessionKey, JSON.stringify({ user, instance }));
  bindPrivateStorage(account);
  await clearOfflineData();
  await replaceOfflineManifest([], 4);
});
afterEach(() => {
  cleanup();
  bindPrivateStorage(null);
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["reconnect", "retry"])("recovers from a failed first connection on %s", async action => {
  localStorage.removeItem(sessionKey);
  const network = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(Response.json(instance));
  vi.stubGlobal("fetch", network);
  open();
  await screen.findByRole("heading", { name: "Can’t reach URL Keep" });
  expect(screen.queryByText("Failed to fetch")).toBeNull();
  if (action === "reconnect") fireEvent(window, new Event("online"));
  else fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("signed out");
  expect(network).toHaveBeenCalledTimes(2);
});

it("handles a reconnect as soon as the connection message appears", async () => {
  localStorage.removeItem(sessionKey);
  const network = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(Response.json(instance));
  vi.stubGlobal("fetch", network);
  // React can paint the message before running passive effects.
  const reconnect = () => {
    if (screen.queryByText("Can’t reach URL Keep")) window.dispatchEvent(new Event("online"));
  };
  render(
    <Profiler id="startup" onRender={reconnect}>
      <AuthProvider><OfflineProvider><Status /></OfflineProvider></AuthProvider>
    </Profiler>,
  );
  await screen.findByText("signed out");
  expect(network).toHaveBeenCalledTimes(2);
});

it("distinguishes an incompatible server from a connection problem", async () => {
  localStorage.removeItem(sessionKey);
  const network = vi.fn(async () => Response.json({ ...instance, protocol: 99 }));
  vi.stubGlobal("fetch", network);
  open();
  await screen.findByRole("heading", { name: "Incompatible server" });
  fireEvent(window, new Event("online"));
  expect(network).toHaveBeenCalledTimes(1);
});

it("opens a cached library before either verification request returns and waits to sync", async () => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    requests.push(path);
    if (path === "/api/instance") {
      await blocked;
      return Response.json(instance);
    }
    if (path === "/api/auth/me") return Response.json(me);
    return Response.json({ revision: 4 });
  }));
  open();
  await screen.findByText("opened locally");
  await screen.findByText("0 of 0 downloads");
  expect(requests).toEqual(["/api/instance", "/api/auth/me"]);
  await act(async () => release());
  await waitFor(() => expect(requests.at(-1)).toBe("/api/sync/revision?since=4"));
  expect(activeScope()).toBe(account);
});

it("opens in airplane mode with no requests, then verifies the session on reconnect", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const network = vi.fn(async (path: string) =>
    Response.json(path === "/api/instance" ? instance : path === "/api/auth/me" ? me : { revision: 4 }));
  vi.stubGlobal("fetch", network);
  open();
  await screen.findByText("opened locally");
  expect(network).not.toHaveBeenCalled();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await waitFor(() => expect(network.mock.calls.map(([path]) => path))
    .toEqual(["/api/instance", "/api/auth/me", "/api/sync/revision?since=4"]));
});

it("retains downloads through a server outage, but honors local logout when unreachable", async () => {
  await (await getOfflineDb()).add("outbox", pending);
  localStorage.setItem("url_keep_watch:" + account, JSON.stringify({ rows: [["clip", { pending: true }]] }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("Unavailable", { status: 503 })));
  open();
  await screen.findByText("opened locally");
  await screen.findByText("offline");
  expect(activeScope()).toBe(account);
  fireEvent.click(screen.getByText("sign out"));
  await screen.findByText("signed out");
  expect(activeScope()).toBeNull();
  expect(JSON.parse(localStorage.getItem(sessionKey)!).user).toBeNull();
  expect(localStorage.getItem("url_keep_watch:" + account)).toBeNull();
  bindPrivateStorage(account);
  expect(await (await getOfflineDb()).count("outbox")).toBe(0);
});

it.each(["same account", "different account", "restored server"])(
  "keeps only unsent edits after expiry and scopes them on login with the %s", async reason => {
    await (await getOfflineDb()).add("outbox", pending);
    const point = { position: 35, duration: 300, watched: false, sequence: 7 };
    const unsent = ["clip", { ...point, pending: true }];
    localStorage.setItem("url_keep_watch:" + account, JSON.stringify({ cursor: 7, rows: [unsent, ["saved", point]] }));
    const nextUser = reason === "different account" ? { ...user, id: "another" } : user;
    let server = instance;
    vi.stubGlobal("fetch", vi.fn(async (path: string) => path === "/api/instance"
      ? Response.json(server)
      : Response.json({ error: { code: "unauthorized", message: "Expired" } }, { status: 401 })));
    function Login() {
      const auth = useAuth();
      return auth.user ? null : <button onClick={() => void auth.setSession(nextUser)}>sign in</button>;
    }
    render(<AuthProvider><OfflineProvider><Status /><Login /></OfflineProvider></AuthProvider>);
    await screen.findByText("signed out");
    expect(activeScope()).toBeNull();
    expect(() => getOfflineDb()).toThrow("No active library");
    // Inspect the local queue before the next sync can send it.
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fireEvent(window, new Event("offline"));
    if (reason === "restored server") server = { ...instance, epoch: "d".repeat(32) };
    fireEvent.click(screen.getByText("sign in"));
    await screen.findByText("sign out");
    expect(activeScope()).toBe(storageScope(location.origin, server, nextUser.id));
    const history = localStorage.getItem("url_keep_watch:" + activeScope());
    expect(JSON.parse(history ?? "null")).toEqual(reason === "same account" ? { cursor: 0, rows: [unsent] } : null);
    const db = await getOfflineDb();
    expect(await db.count("sync_meta")).toBe(0);
    expect(await db.getAll("outbox")).toEqual(reason === "same account" ? [{ ...pending, key: expect.any(Number) }] : []);
  },
);

it.each(["revoked", "changed user", "restored server"])("detaches a %s session before sync", async reason => {
  const network = vi.fn(async (path: string) => {
    if (path === "/api/instance")
      return Response.json(reason === "restored server" ? { ...instance, epoch: "d".repeat(32) } : instance);
    if (reason === "revoked") return Response.json({ error: { code: "unauthorized", message: "Expired" } }, { status: 401 });
    return Response.json(reason === "changed user" ? { ...me, user: { ...user, id: "somebody else" } } : me);
  });
  vi.stubGlobal("fetch", network);
  open();
  await screen.findByText("signed out");
  expect(activeScope()).toBeNull();
  expect(network.mock.calls.every(([path]) => !path.includes("/sync/"))).toBe(true);
});

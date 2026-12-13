import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UrlKeepClient } from "@url-keep/api-client";
import { bindPrivateStorage } from "../offline/db";
import { WatchHistory, formatTime } from "./progress";
import { VideoFiles, availableBytes, GB } from "./files";

beforeEach(() => {
  const storage = new Map();
  vi.stubGlobal("localStorage", {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  bindPrivateStorage("alice");
});
afterEach(() => {
  bindPrivateStorage(null);
  vi.unstubAllGlobals();
});

it("respects both the device allowance and browser headroom even when the limit is lowered", () => {
  expect(availableBytes(2 * GB, GB, { quota: 10 * GB })).toBe(GB);
  expect(availableBytes(GB, 2 * GB, {})).toBe(0);
  expect(availableBytes(2 * GB, 0, { quota: GB, usage: 800e6 })).toBe(72e6);
  expect(formatTime(7209)).toBe("2:00:09");
});

it("replays disconnected checkpoints only in the same library and accepts a newer remote version", async () => {
  const saved = { position: 17, duration: 3600, sequence: 0, watched: false };
  const newer = { ...saved, position: 120, sequence: 4 };
  const saveWatch = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ state: newer, applied: false });
  const client = {
    saveWatch,
    watchChanges: async () => ({ items: [] }),
  } as unknown as UrlKeepClient;
  const history = new WatchHistory(client, vi.fn());
  history.set("x", 17.6, 3600);
  await Promise.resolve();
  bindPrivateStorage("bob");
  const other = new WatchHistory(client, vi.fn());
  await other.sync();
  expect(other.get("x").position).toBe(0);
  expect(saveWatch).toHaveBeenCalledTimes(1);
  bindPrivateStorage("alice");
  const next = new WatchHistory(client, vi.fn());
  expect(next.get("x")).toEqual(saved);
  await next.sync();
  expect(next.get("x")).toEqual(newer);
  expect(saveWatch).toHaveBeenLastCalledWith("x", saved);
});

it("does not let an in-flight checkpoint erase a later mark watched", async () => {
  let finish!: (value: unknown) => void;
  const one = new Promise((resolve) => {
    finish = resolve;
  });
  const saveWatch = vi
    .fn()
    .mockReturnValueOnce(one)
    .mockImplementation(async (_, body) => ({ applied: true, state: { ...body, sequence: 3 } }));
  const client = {
    saveWatch,
    watchChanges: async () => ({ items: [] }),
  } as unknown as UrlKeepClient;
  const history = new WatchHistory(client, vi.fn());
  history.set("x", 23, 60);
  history.set("x", 0, 60, true);
  finish({ applied: true, state: { position: 23, duration: 60, sequence: 2, watched: false } });
  await history.sync();
  expect(saveWatch).toHaveBeenLastCalledWith("x", {
    position: 0,
    duration: 60,
    sequence: 2,
    watched: true,
  });
  expect(history.get("x")).toMatchObject({ sequence: 3, watched: true });
});

it("keeps another tab's file index when changing the limit", () => {
  const tab = new VideoFiles({} as UrlKeepClient, vi.fn());
  localStorage.setItem(
    "url_keep_video:alice",
    JSON.stringify({ copies: [{ id: "x", size: GB }], confirmed: true }),
  );
  tab.configure({ limit: GB });
  expect(tab.has("x")).toBe(true);
  expect(tab.used).toBe(GB);
  expect(tab.confirmed).toBe(true);
});

it("drops deleted saves even when a checkpoint is waiting for a connection", async () => {
  const client = {
    saveWatch: vi.fn().mockRejectedValue(new Error("offline")),
  } as unknown as UrlKeepClient;
  const history = new WatchHistory(client, vi.fn());
  history.set("gone", 17, 123);
  history.reconcile(new Set());
  expect(new WatchHistory(client, vi.fn()).get("gone").position).toBe(0);
});

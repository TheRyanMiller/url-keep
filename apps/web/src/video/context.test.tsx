// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindPrivateStorage } from "../offline/db";
import { useVideos, Videos } from "./context";

const watchChanges = vi.fn().mockResolvedValue({ items: [] });
const verify = vi.fn().mockResolvedValue(undefined);
const auth = { user: { id: "reader" }, client: { watchChanges }, verify };
const local = { items: [{ bucket: "videos", id: "one" }], state: { accepted_revision: 3 }, pending: [] };
const getLibrary = vi.fn().mockResolvedValue(local);
const session = { initialized: true, online: true, manager: { getLibrary }, syncVersion: 1 };
vi.mock("../session", () => ({ useAuth: () => auth, useOffline: () => session }));

beforeEach(() => {
  vi.useFakeTimers();
  bindPrivateStorage("reader");
  session.online = true;
});
afterEach(() => {
  cleanup();
  bindPrivateStorage(null);
  localStorage.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("checks video progress when returning to an unchanged list and suspends checks offline", async () => {
  const view = render(<Videos>Video</Videos>);
  await act(async () => {});
  expect(watchChanges).toHaveBeenCalledOnce();
  expect(verify).toHaveBeenCalledBefore(watchChanges);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => vi.advanceTimersByTimeAsync(60000).then(() => {}));
  expect(watchChanges).toHaveBeenCalledOnce();
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await act(async () => vi.advanceTimersByTimeAsync(60000).then(() => {}));
  expect(watchChanges).toHaveBeenCalledTimes(3);
  session.online = false;
  view.rerender(<Videos>Video</Videos>);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(watchChanges).toHaveBeenCalledTimes(3);
  session.online = true;
  view.rerender(<Videos>Video</Videos>);
  await act(async () => {});
  expect(watchChanges).toHaveBeenCalledTimes(4);
});

it("does no video polling for a text library", async () => {
  getLibrary.mockResolvedValueOnce({ ...local, items: [{ bucket: "reading", id: "one" }] });
  render(<Videos>Book</Videos>);
  await act(async () => vi.advanceTimersByTimeAsync(120000).then(() => {}));
  expect(watchChanges).not.toHaveBeenCalled();
});

it("preserves watch progress through a partial list or a pending deletion until removal is confirmed", async () => {
  session.online = false;
  const checkpoint = { sequence: 4, position: 90, duration: 180, watched: false };
  localStorage.setItem("url_keep_watch:reader", JSON.stringify({ cursor: 4, rows: [["older", checkpoint]] }));
  const point = vi.fn();
  function Position() {
    point(useVideos().history.get("older").position);
    return null;
  }
  getLibrary.mockResolvedValueOnce({ ...local, state: { initial: { cursor: "next" } } });
  const view = render(<Videos><Position /></Videos>);
  await act(async () => {});
  expect(point).toHaveBeenLastCalledWith(90);
  getLibrary.mockResolvedValueOnce({ ...local, pending: [{ kind: "delete", id: "older" }] });
  session.syncVersion++;
  view.rerender(<Videos><Position /></Videos>);
  await act(async () => {});
  expect(point).toHaveBeenLastCalledWith(90);
  session.syncVersion++;
  view.rerender(<Videos><Position /></Videos>);
  await act(async () => {});
  expect(point).toHaveBeenLastCalledWith(0);
});

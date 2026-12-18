// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindPrivateStorage } from "../offline/db";
import { Videos } from "./context";

const watchChanges = vi.fn().mockResolvedValue({ items: [] });
const verify = vi.fn().mockResolvedValue(undefined);
const auth = { user: { id: "reader" }, client: { watchChanges }, verify };
const getBookmarks = vi.fn().mockResolvedValue([{ bucket: "videos", id: "one" }]);
const session = { initialized: true, online: true, manager: { getBookmarks }, syncVersion: 1 };
vi.mock("../session", () => ({ useAuth: () => auth, useOffline: () => session }));

beforeEach(() => {
  vi.useFakeTimers();
  bindPrivateStorage("reader");
  session.online = true;
});
afterEach(() => {
  cleanup();
  bindPrivateStorage(null);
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
  getBookmarks.mockResolvedValueOnce([{ bucket: "reading", id: "one" }]);
  render(<Videos>Book</Videos>);
  await act(async () => vi.advanceTimersByTimeAsync(120000).then(() => {}));
  expect(watchChanges).not.toHaveBeenCalled();
});

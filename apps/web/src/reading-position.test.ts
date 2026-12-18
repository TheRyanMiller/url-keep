// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindPrivateStorage } from "./offline/db";
import { readFinished, readPositions, setArticleRead, useReadingPosition } from "./reading-position";

beforeEach(() => {
  localStorage.clear();
  bindPrivateStorage("test");
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(window.innerHeight + 1000);
});

afterEach(() => {
  cleanup();
  bindPrivateStorage(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function scroll(top: number) {
  vi.stubGlobal("scrollY", top);
  window.dispatchEvent(new Event("scroll"));
}

it("does not measure the whole document to open a new article at the top", () => {
  const height = vi.spyOn(document.documentElement, "scrollHeight", "get");
  renderHook(() => useReadingPosition("new", ""));
  expect(height).not.toHaveBeenCalled();
  expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
});

it("resumes the exact article, starts a replacement at the top and forgets finished copies", () => {
  const reader = renderHook((id) => useReadingPosition(id, ""), { initialProps: "one" });
  scroll(350);
  reader.rerender("replacement");
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
  expect(readPositions()).toEqual({ one: 0.35 });
  reader.rerender("one");
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 350);
  scroll(995);
  reader.unmount();
  expect(readPositions()).toEqual({});
});

it("remembers which articles were read to the end, even after scrolling back up", () => {
  const reader = renderHook((id) => useReadingPosition(id, ""), { initialProps: "one" });
  scroll(400);
  expect([...readFinished()]).toEqual([]);
  scroll(995);
  reader.rerender("two");
  scroll(300);
  reader.rerender("one");
  scroll(0);
  reader.unmount();
  expect([...readFinished()]).toEqual(["one"]);
  expect(readPositions()).toEqual({ two: 0.3 });
});

it("does not write pending progress after sign-out or an account change", () => {
  const reader = renderHook(() => useReadingPosition("private", ""));
  scroll(350);
  bindPrivateStorage("other");
  reader.unmount();
  expect(localStorage.length).toBe(0);
});

it("marks a single copy read or unread, without changing the rest of the list", () => {
  localStorage.setItem("url_keep_reading:test", JSON.stringify({ one: 0.6, two: 0.2, three: 1 }));
  expect(setArticleRead("one", true)).toBe(true);
  expect(readPositions()).toEqual({ two: 0.2 });
  expect(readFinished()).toEqual(new Set(["one", "three"]));
  const reader = renderHook(() => useReadingPosition("one", ""));
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
  reader.unmount();
  expect(setArticleRead("one", false)).toBe(true);
  expect(readFinished()).toEqual(new Set(["three"]));
  expect(readPositions()).toEqual({ two: 0.2 });
});

it("reports a failed reading change without assuming device storage is available", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  expect(setArticleRead("one", true)).toBe(false);
  expect(readFinished().size).toBe(0);
  bindPrivateStorage(null);
  expect(setArticleRead("one", false)).toBe(false);
});

it("flushes on pagehide without overwriting a later position from another tab", () => {
  const reader = renderHook(() => useReadingPosition("story", ""));
  scroll(520);
  window.dispatchEvent(new Event("pagehide"));
  expect(readPositions()).toEqual({ story: 0.52 });
  localStorage.setItem("url_keep_reading:test", JSON.stringify({ story: 0.7 }));
  reader.unmount();
  expect(readPositions()).toEqual({ story: 0.7 });
});

it("discards invalid positions and keeps only the 300 most recent articles", () => {
  const entries = Array.from({ length: 300 }, (_, i) => ["article-" + i, 0.5]);
  localStorage.setItem(
    "url_keep_reading:test",
    JSON.stringify({ ...Object.fromEntries(entries), invalid: null, pastEnd: 2 }),
  );
  const reader = renderHook(() => useReadingPosition("new", ""));
  scroll(600);
  reader.unmount();
  const positions = readPositions();
  expect(Object.keys(positions)).toHaveLength(300);
  expect(positions["article-0"]).toBeUndefined();
  expect(positions["article-1"]).toBe(0.5);
  expect(positions.new).toBe(0.6);
});

// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useShownLocation, useTransitionHold } from "./screen-transition";

// The list and its dialog are one screen, as in the app.
const screenOf = (pathname: string) => (pathname === "/add" ? "/" : pathname);
let go: ReturnType<typeof useNavigate>;
let finishLoading: () => void;

function Article() {
  const [loading, setLoading] = useState(true);
  useTransitionHold(loading);
  finishLoading = () => setLoading(false);
  return <p>{loading ? "loading article" : "article"}</p>;
}

function Screens() {
  const location = useShownLocation(useLocation(), screenOf);
  go = useNavigate();
  return (
    <Routes location={location}>
      <Route path="/" element={<p>list</p>} />
      <Route path="/add" element={<p>list with dialog</p>} />
      <Route path="/read" element={<Article />} />
    </Routes>
  );
}

// Stands in for the browser: it keeps the update until the test "captures" the old screen.
function stubViewTransitions() {
  const updates: (() => Promise<void>)[] = [];
  const start = vi.fn((update: () => Promise<void>) => {
    updates.push(update);
    return { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition: vi.fn() };
  });
  Object.assign(document, { startViewTransition: start });
  return { start, updates };
}

function open() {
  render(
    <MemoryRouter>
      <Screens />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "startViewTransition");
});

describe("screen transitions", () => {
  it("changes screen at once in a browser without view transitions", async () => {
    open();
    await act(async () => go("/read"));
    expect(screen.getByText("loading article")).toBeVisible();
  });

  it("follows the address within one screen without a transition", async () => {
    const { start } = stubViewTransitions();
    open();
    await act(async () => go("/add"));
    expect(screen.getByText("list with dialog")).toBeVisible();
    expect(start).not.toHaveBeenCalled();
  });

  it("keeps the screen being left until the next one has its content", async () => {
    const { updates } = stubViewTransitions();
    open();
    await act(async () => go("/read"));
    expect(screen.getByText("list")).toBeVisible();

    let revealed = false;
    await act(async () => {
      void updates[0]!().then(() => (revealed = true));
    });
    expect(screen.getByText("loading article")).toBeInTheDocument();
    expect(revealed).toBe(false);

    await act(async () => finishLoading());
    expect(screen.getByText("article")).toBeVisible();
    expect(revealed).toBe(true);
  });

  it("stops waiting for a slow screen after a moment", async () => {
    vi.useFakeTimers();
    const { updates } = stubViewTransitions();
    open();
    await act(async () => go("/read"));

    let revealed = false;
    await act(async () => {
      void updates[0]!().then(() => (revealed = true));
    });
    expect(revealed).toBe(false);
    await act(async () => vi.advanceTimersByTime(300));
    expect(revealed).toBe(true);
    expect(screen.getByText("loading article")).toBeVisible();
  });

  it("does not animate again after a swipe the browser already animated", async () => {
    const { start } = stubViewTransitions();
    open();
    const swipe = new PopStateEvent("popstate");
    Object.defineProperty(swipe, "hasUAVisualTransition", { value: true });
    await act(async () => {
      window.dispatchEvent(swipe);
      go("/read");
    });
    expect(screen.getByText("loading article")).toBeVisible();
    expect(start).not.toHaveBeenCalled();
  });
});

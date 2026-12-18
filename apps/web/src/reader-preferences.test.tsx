// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReaderDocument } from "./Reader";

function renderReader(contentHtml = "<p>Readable article text.</p>", preview = false) {
  return render(
    <ReaderDocument
      contentHtml={contentHtml}
      preview={preview}
      extractionStatus="complete"
      header={<span>Reader</span>}
      sourceUrl="https://publisher.example/article"
      title="Article"
    />,
  );
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.style;
  delete document.documentElement.dataset.palette;
  delete document.documentElement.dataset.typeface;
  delete document.documentElement.dataset.spacing;
  delete document.documentElement.dataset.theme;
});

describe("reader preferences", () => {
  it("compares adjacent choices with the keyboard and leaves browser navigation alone", () => {
    renderReader();
    const button = (name: string) => screen.getByRole("button", { name });
    fireEvent.click(button("Reading preferences"));
    const medium = button("Medium text size");
    medium.focus();
    fireEvent.keyDown(medium, { key: "ArrowLeft", altKey: true });
    expect(medium).toHaveFocus();
    expect(medium).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(medium, { key: "ArrowRight" });
    expect(button("Large text size")).toHaveFocus();
    expect(button("Large text size")).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(button("paper"), { key: "ArrowLeft" });
    expect(button("plum")).toHaveFocus();
    expect(button("plum")).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(button("plum"), { key: "Escape" });
    expect(button("Reading preferences")).toHaveFocus();
  });

  it("uses one saved line spacing throughout the reader independently of text size", () => {
    const first = renderReader();
    fireEvent.click(screen.getByRole("button", { name: "Reading preferences" }));
    fireEvent.click(screen.getByRole("button", { name: "loose line spacing" }));
    expect(localStorage.getItem("url_keep_reader_spacing")).toBe("loose");
    expect(document.documentElement.dataset.spacing).toBe("loose");
    expect(document.querySelector(".reader-content")).toHaveClass("reader-content-size-m");
    first.unmount();
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "Reading preferences" }));
    expect(screen.getByRole("button", { name: "loose line spacing" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the current paragraph in place when the text reflows", () => {
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "Reading preferences" }));
    const paragraph = screen.getByText("Readable article text.");
    const move = vi.fn();
    vi.stubGlobal("scrollY", 1500);
    vi.stubGlobal("scrollBy", move);
    let frame!: FrameRequestCallback;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frame = callback; });
    const hit = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [paragraph] });
    try {
      vi.spyOn(paragraph, "getBoundingClientRect")
        .mockReturnValueOnce(new DOMRect(0, 240, 350, 80))
        .mockReturnValue(new DOMRect(0, 710, 350, 120));
      fireEvent.click(screen.getByRole("button", { name: "Large text size" }));
      frame(0);
      expect(screen.getByText("Readable article text.")).toBe(paragraph);
      expect(move).toHaveBeenCalledWith(0, 470);
    } finally {
      if (hit) Object.defineProperty(document, "elementsFromPoint", hit);
      else Reflect.deleteProperty(document, "elementsFromPoint");
    }
  });

  it("keeps text size and theme in one menu and persists both choices", () => {
    const reader = renderReader();

    fireEvent.click(screen.getByRole("button", { name: "Reading preferences" }));
    expect(screen.getByRole("group", { name: "Reading preferences" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Medium text size" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Switch to dark theme" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Switch to light theme" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.getByRole("button", { name: "Switch to light theme" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Large text size" }));
    expect(localStorage.getItem("url_keep_reader_text_size")).toBe("l");
    expect(document.querySelector(".reader-content")).toHaveClass("reader-content-size-l");
    expect(screen.getByRole("group", { name: "Reading preferences" })).toBeVisible();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("group", { name: "Reading preferences" })).not.toBeInTheDocument();

    reader.unmount();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("url_keep_theme")).toBe("dark");
  });

  it("changes the typeface without losing the chosen style or reading size", () => {
    localStorage.setItem("url_keep_style", "press");
    localStorage.setItem("url_keep_reader_text_size", "l");
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "Reading preferences" }));
    expect(screen.getByRole("button", { name: "serif" })).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.dataset.typeface).toBe("serif");
    fireEvent.click(screen.getByRole("button", { name: "sans" }));
    expect(screen.getByRole("button", { name: "sans" })).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.dataset).toMatchObject({ style: "press", typeface: "sans" });
    expect(localStorage.getItem("url_keep_typeface")).toBe("sans");
    expect(document.querySelector(".reader-content")).toHaveClass("reader-content-size-l");
  });

  it("changes only the palette while keeping the reader and its menu open", () => {
    localStorage.setItem("url_keep_style", "press");
    localStorage.setItem("url_keep_typeface", "sans");
    localStorage.setItem("url_keep_reader_text_size", "l");
    renderReader();
    const article = screen.getByRole("article");
    fireEvent.click(screen.getByRole("button", { name: "Reading preferences" }));
    expect(screen.getByRole("button", { name: "paper" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "plum" }));
    expect(localStorage.getItem("url_keep_palette")).toBe("plum");
    expect(document.documentElement.dataset).toMatchObject({
      palette: "plum",
      typeface: "sans",
      style: "press",
      theme: "light",
    });
    expect(screen.getByRole("button", { name: "plum" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("article")).toBe(article);
    expect(document.querySelector(".reader-content")).toHaveClass("reader-content-size-l");
  });
});

describe("article contents", () => {
  const story = "<h2>Interlude</h2><p>One</p><h3>Interlude</h3><p>Two</p>";

  it("keeps the toolbar small for short reads and previews", () => {
    const first = renderReader("<h2>One heading</h2><p>Short read</p>");
    expect(screen.queryByRole("button", { name: "Contents" })).toBeNull();
    first.unmount();
    renderReader(story, true);
    expect(screen.queryByRole("button", { name: "Contents" })).toBeNull();
  });

  it("jumps to the chosen heading, restores keyboard focus and marks the current passage", () => {
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
      close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
    });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => callback(0));
    renderReader(story);
    const trigger = screen.getByRole("button", { name: "Contents" });
    const headings = screen.getAllByRole("heading", { name: "Interlude" });
    const target = headings[1]!;
    target.scrollIntoView = vi.fn();
    fireEvent.click(trigger);
    expect(screen.getByRole("button", { name: "Start" })).toHaveFocus();
    fireEvent.click(screen.getAllByRole("button", { name: "Interlude" })[1]!);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(target).toHaveFocus();
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    vi.stubGlobal("scrollY", 100);
    fireEvent.click(trigger);
    const current = screen.getByRole("button", { current: "location" });
    expect(current).toHaveFocus();
    expect(current).toHaveTextContent("02Interlude");
  });
});

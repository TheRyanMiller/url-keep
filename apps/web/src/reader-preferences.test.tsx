// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReaderDocument } from "./Reader";

function renderReader() {
  return render(
    <ReaderDocument
      contentHtml="<p>Readable article text.</p>"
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
  delete document.documentElement.dataset.style;
  delete document.documentElement.dataset.palette;
  delete document.documentElement.dataset.typeface;
  delete document.documentElement.dataset.theme;
});

describe("reader preferences", () => {
  it("keeps text size and theme in one menu and persists both choices", () => {
    renderReader();

    fireEvent.click(screen.getByRole("button", { name: "Reading preferences" }));
    expect(screen.getByRole("group", { name: "Reading preferences" })).toBeVisible();
    expect(screen.getByRole("button", { name: "M text size" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Switch to dark theme" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Switch to light theme" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("url_keep_theme")).toBe("dark");
    expect(screen.getByRole("button", { name: "Switch to light theme" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "L text size" }));
    expect(localStorage.getItem("url_keep_reader_text_size")).toBe("l");
    expect(document.querySelector(".reader-content")).toHaveClass("reader-content-size-l");
    expect(screen.getByRole("group", { name: "Reading preferences" })).toBeVisible();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("group", { name: "Reading preferences" })).not.toBeInTheDocument();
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
    expect(screen.getByRole("button", { name: "graphite" })).toHaveAttribute(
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

  it("keeps the chosen theme for the whole app after the reader closes", () => {
    const reader = renderReader();
    fireEvent.click(screen.getByRole("button", { name: "Reading preferences" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));

    reader.unmount();

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("url_keep_theme")).toBe("dark");
  });
});

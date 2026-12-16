// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ReaderDocument } from "./Reader";

afterEach(cleanup);

function reader(html: string) {
  return render(<ReaderDocument contentHtml={html} extractionStatus="complete" title="Essay"
    sourceUrl="https://review.example/story" header={<span>Read</span>} />);
}

it("separates cached popups before the browser breaks the paragraph, preserving note links", () => {
  const pop = '<sup><a href="https://review.example/story#user-content-fn-ref">7</a><span>\n' +
    '<p>Source <a href="https://example.org/source">here</a>.</p>\n</span></sup>';
  const page = reader(`<p>The authors${pop} agree${pop}.</p>`);
  const refs = page.getAllByRole("button", { name: "Note 7" });
  expect(refs).toHaveLength(2);
  expect(refs[0].closest("p")?.textContent).toBe("The authors7 agree7.");
  expect(page.container.querySelector("details")).not.toHaveAttribute("open");
  expect(page.getByText("Notes (1)")).toBeInTheDocument();
  fireEvent.pointerOver(refs[0]);
  const panel = page.getByRole("dialog", { name: "Note 7" });
  expect(within(panel).getByRole("link", { name: "here" })).toHaveAttribute("href", "https://example.org/source");
  fireEvent.click(refs[0]);
  expect(panel).toHaveFocus();
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(page.queryByRole("dialog")).toBeNull();
  expect(refs[0]).toHaveFocus();
  fireEvent.click(refs[1]);
  fireEvent.click(page.getByRole("button", { name: "Close note" }));
  expect(refs[1]).toHaveFocus();
});

it("preserves named links, shortens bare addresses and keeps notes sanitized", () => {
  const url = "https://www.example.org/sources/long?x=2";
  const page = reader(`<p>See ${url}, <a href="${url}">${url}</a> and <a href="${url}">the study</a><sup><a href="#n" data-keep-ref="1">1</a></sup>.</p>
    <div data-keep-note="1"><p>Study <a href="javascript:evil()">notes</a>.</p><script>bad()</script></div>
    <pre>${url}</pre>`);
  const links = page.getAllByRole("link", { name: "example.org" });
  expect(links).toHaveLength(2);
  for (const link of links) expect(link).toHaveAttribute("href", url);
  expect(page.getByRole("link", { name: "the study" })).toHaveAttribute("href", url);
  expect(page.container.querySelector("pre")?.textContent).toBe(url);
  fireEvent.click(page.getByRole("button", { name: "Note 1" }));
  expect(page.getByRole("dialog")).toHaveTextContent("Study notes.");
  expect(page.container.querySelector('script, a[href^="javascript"]')).toBeNull();
  fireEvent.pointerDown(document.body);
  expect(page.queryByRole("dialog")).toBeNull();
});

it("opens a named explanation and returns from a nested citation without losing the sentence", () => {
  const page = reader(`<p>Check <a href="#tides" data-keep-ref="s1">the tides</a> before leaving.</p>
    <div data-keep-note="s1"><p>Local time<sup><a data-keep-ref="7" href="#fn7">7</a></sup>.</p></div>
    <div data-keep-note="7"><p>From the observatory.</p></div>`);
  const term = page.getByRole("button", { name: "the tides" });
  expect(term.closest("p")?.textContent).toBe("Check the tides before leaving.");
  expect(page.getByText("Notes (1)")).toBeInTheDocument();
  fireEvent.click(term);
  const panel = page.getByRole("dialog", { name: "the tides" });
  fireEvent.click(within(panel).getByRole("button", { name: "Note 7" }));
  expect(page.getByRole("dialog", { name: "Note 7" })).toHaveTextContent("From the observatory.");
  fireEvent.click(within(panel).getByRole("button", { name: /Back/ }));
  expect(panel).toHaveTextContent("Local time");
  fireEvent.click(within(panel).getByRole("button", { name: "Note 7" }));
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(panel).toHaveTextContent("Local time");
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(term).toHaveFocus();
});

it("retains the publication calendar day across offsets", () => {
  const page = render(<ReaderDocument contentHtml="<p>Story</p>" extractionStatus="complete" title="Essay"
    publishedDate="2026-11-03T00:00:00+14:00" sourceUrl="https://review.example/story" header={<span>Read</span>} />);
  expect(page.getByText("Nov 3, 2026")).toBeInTheDocument();
});

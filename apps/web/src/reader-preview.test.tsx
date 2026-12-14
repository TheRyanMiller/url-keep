// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ReaderDocument } from "./Reader";

afterEach(cleanup);

it("marks a possible preview under the title and explains it behind the info icon", () => {
  const reader = (preview: boolean) => (
    <ReaderDocument
      contentHtml="<p>Subscribe to keep reading.</p>"
      extractionStatus="complete"
      header={<span>Reader</span>}
      preview={preview}
      sourceUrl="https://publisher.example/story"
      title="Article title"
    />
  );
  const view = render(reader(false));
  expect(screen.queryByText("possible preview")).toBeNull();

  view.rerender(reader(true));
  expect(screen.getByText("possible preview")).toBeVisible();
  expect(screen.getByRole("tooltip", { hidden: true })).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "About possible preview" }));
  expect(screen.getByRole("tooltip")).toHaveTextContent("before a paywall or sign-up");
});

it("puts the publisher, photo and excerpt first while preserving the saved text", () => {
  const props = {
    contentHtml: "<p>You have a preview view of this article while we are checking your access. When we have confirmed access, the full article content will load.</p>" +
      '<p>First paragraph.</p><p>· 8:57 min</p><figure><img src="https://img.example/story" alt="The harbor"></figure>' +
      "<p>Last paragraph.</p>",
    extractionStatus: "complete" as const,
    header: <span>Reader</span>,
    preview: true,
    sourceUrl: "https://publisher.example/story?ref=app",
    title: "Article title",
    author: "A. Writer",
    siteName: "The Harbor Post",
    wordCount: 397,
    audioControl: <button>Listen</button>,
  };
  const view = render(<ReaderDocument {...props} />);
  expect(screen.getByText("A. Writer")).toBeVisible();
  expect(screen.getByText("First paragraph.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Read in The Harbor Post" })).toHaveAttribute("href", props.sourceUrl);
  expect(screen.getAllByRole("img", { name: "The harbor" })).toHaveLength(1);
  expect(screen.queryByText(/checking your access|8:57|2 min read|Listen/)).toBeNull();
  fireEvent.click(screen.getByText("More from the saved copy"));
  expect(screen.getByText("Last paragraph.")).toBeVisible();
  view.rerender(<ReaderDocument {...props} sourceAvailable={false} />);
  expect(screen.queryByRole("link", { name: "Read in The Harbor Post" })).toBeNull();
  expect(screen.getByText("First paragraph.")).toBeVisible();
  view.rerender(<ReaderDocument {...props} preview={false} />);
  expect(screen.getByText("2 min read")).toBeVisible();
  expect(screen.getByText("Listen")).toBeVisible();
  expect(screen.getByText("Last paragraph.")).toBeVisible();
});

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

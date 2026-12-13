import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { isPreviewCopy, readAccessMarkers, type AccessMarkers } from "./completeness";

const none: AccessMarkers = { accessibleForFree: null, declaredWords: null };
const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(" ");
const preview = (text: string, markers = none) =>
  isPreviewCopy({ text, words: text.split(/\s+/).length, markers });

describe("preview copies", () => {
  it("catches a teaser that stops at a subscribe prompt", () => {
    expect(preview(`${words(28)}. Subscribe to continue reading.`)).toBe(true);
    expect(preview(`${words(300)}. You have reached your limit of free articles this month.`)).toBe(true);
    expect(preview(`${words(200)} Create a free account to keep reading.`)).toBe(true);
    expect(preview(`${words(200)} This story is for subscribers only.`)).toBe(true);
  });

  it("keeps full articles that end with a promotion or mention subscribing", () => {
    expect(preview(`${words(1200)}. Subscribe to continue reading our newsletter.`)).toBe(false);
    expect(preview(`${words(500)}. Subscribe to our newsletter for more.`)).toBe(false);
    expect(preview(`Continue reading the full story below. ${words(600)}`)).toBe(false);
    expect(preview(words(400))).toBe(false);
  });

  it("reads ordinary endings as endings", () => {
    expect(preview(`${words(600)}. She closed the book, then opened it again to keep reading.`)).toBe(false);
    expect(preview(`${words(600)}. But that is the rest of the story.`)).toBe(false);
    expect(preview(`${words(600)}. Read the full story at the Harbor Ledger.`)).toBe(false);
    expect(preview(`${words(600)}. Continue reading the story in part two.`)).toBe(false);
  });

  it("needs two weak signs before calling a copy a preview", () => {
    const footer = `${words(240)}. Already a subscriber? Log in.`;
    expect(preview(footer)).toBe(false);
    expect(preview(words(300), { accessibleForFree: null, declaredWords: 2000 })).toBe(false);
    expect(preview(words(300), { accessibleForFree: false, declaredWords: null })).toBe(false);
    expect(preview(footer, { accessibleForFree: false, declaredWords: null })).toBe(true);
    expect(preview(footer, { accessibleForFree: null, declaredWords: 2000 })).toBe(true);
    expect(preview(words(300), { accessibleForFree: false, declaredWords: 2000 })).toBe(true);
    expect(preview(words(850), { accessibleForFree: false, declaredWords: 900 })).toBe(false);
    expect(preview(words(1200), { accessibleForFree: false, declaredWords: 4000 })).toBe(true);
    expect(preview(`${words(1200)}. Already a subscriber? Log in.`, { accessibleForFree: false, declaredWords: null })).toBe(false);
  });

  it("knows a paid article of a few lines is the teaser", () => {
    expect(preview(words(80), { accessibleForFree: false, declaredWords: null })).toBe(true);
    expect(preview(words(130), { accessibleForFree: false, declaredWords: null })).toBe(false);
  });

  it("reads access markers from structured data", () => {
    const { document } = parseHTML(`<html><head>
      <script type="application/ld+json">not json</script>
      <script type="application/ld+json">{"@graph":[{"@type":"WebPage"},
        {"@type":["NewsArticle"],"isAccessibleForFree":"False","wordCount":"1,450"}]}</script>
    </head><body></body></html>`);
    expect(readAccessMarkers(document)).toEqual({ accessibleForFree: false, declaredWords: 1450 });
  });
});

// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { ARTICLE_SANITIZER_HOSTILE_FIXTURES } from "../../../packages/shared/src/hostile.fixture";
import { prepareReaderContent, sanitizeArticleHtml } from "./article-sanitize";

describe("reader sanitizer", () => {
  it("reuses prepared text only within one library and evicts older articles", () => {
    const library = {};
    const origin = "https://example.test";
    const html = '<p>Read <img src="https://example.test/map.png"> a map.</p>';
    const first = prepareReaderContent(html, origin, false, library);
    expect(first.images).toEqual(["https://example.test/map.png"]);
    expect(prepareReaderContent(html, origin, false, library)).toBe(first);
    expect(prepareReaderContent(html, origin, false, {})).not.toBe(first);
    expect(prepareReaderContent(html, origin, true, library)).not.toBe(first);
    expect(prepareReaderContent(html + " updated", origin, false, library)).not.toBe(first);
    expect(prepareReaderContent(html, origin)).not.toBe(first);
    for (let i = 0; i < 6; i++) prepareReaderContent("Article " + i, origin, false, library);
    expect(prepareReaderContent(html, origin, false, library)).not.toBe(first);
  });

  for (const fixture of ARTICLE_SANITIZER_HOSTILE_FIXTURES) {
    it(`enforces the shared policy for ${fixture.name}`, () => {
      const result = sanitizeArticleHtml(fixture.html, "https://api.example.com");
      for (const value of fixture.retained) expect(result).toContain(value);
      for (const value of fixture.removed) expect(result).not.toContain(value);
    });
  }
});

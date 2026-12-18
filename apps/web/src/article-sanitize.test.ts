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

  it("repairs cached link hints without changing the surrounding text or inline formatting", () => {
    const html =
      '<p>Use <a href="/api"><span><code>mode</code></span>\u2060' +
      '<span>(opens in a new window)</span></a>, then <a href="/help">help [opens in new tab]</a>.</p>' +
      '<p>Keep (opens in a new window) and <a href="/only">(opens in a new tab)</a>.</p>';
    const result = sanitizeArticleHtml(html, "https://api.example.com");
    const article = document.createElement("article");
    article.innerHTML = result;
    expect(article.querySelector("p")?.textContent).toBe("Use mode, then help.");
    expect(article.querySelector('a[href="/api"] code')?.textContent).toBe("mode");
    expect(article.lastElementChild?.textContent).toBe(
      "Keep (opens in a new window) and (opens in a new tab).",
    );
    expect(sanitizeArticleHtml(result, "https://api.example.com")).toBe(result);
  });

  for (const fixture of ARTICLE_SANITIZER_HOSTILE_FIXTURES) {
    it(`enforces the shared policy for ${fixture.name}`, () => {
      const result = sanitizeArticleHtml(fixture.html, "https://api.example.com");
      for (const value of fixture.retained) expect(result).toContain(value);
      for (const value of fixture.removed) expect(result).not.toContain(value);
    });
  }
});

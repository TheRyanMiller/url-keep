// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { ARTICLE_SANITIZER_HOSTILE_FIXTURES } from "../../../packages/shared/src/hostile.fixture";
import { prepareReaderContent, sanitizeArticleHtml } from "./article-sanitize";

describe("reader sanitizer", () => {
  it("indexes real section headings in order, including repeated titles, only in complete copies", () => {
    const html = `<h2>On <em>water</em></h2><p>Text</p><h3> Depth </h3>
      <blockquote><h3>Quote</h3></blockquote><h2> </h2><h2>On water</h2>`;
    const content = prepareReaderContent(html, "https://example.test");
    expect(content.sections).toEqual([
      { title: "On water", level: 2 }, { title: "Depth", level: 3 }, { title: "On water", level: 2 },
    ]);
    const template = document.createElement("template");
    template.innerHTML = content.html;
    const targets = Array.from(template.content.querySelectorAll<HTMLElement>("[data-section]"));
    expect(targets.map(node => node.dataset.section)).toEqual(["0", "1", "2"]);
    expect(targets.every(node => node.tabIndex === -1)).toBe(true);
    expect(prepareReaderContent(html, "https://example.test", true).sections).toEqual([]);
  });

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

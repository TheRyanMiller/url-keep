// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { ARTICLE_SANITIZER_HOSTILE_FIXTURES } from "../../../packages/shared/src/hostile.fixture";
import { prepareReaderContent, sanitizeArticleHtml } from "./article-sanitize";

describe("reader sanitizer", () => {
  it("repairs old downloads in place in the reader without flattening links or inline formatting", () => {
    const saved = `<div><figure><img src="https://example.test/pier">
      <figcaption><span>The last boat.</span><span><span>Credit...</span><span><a href="/photos">River Desk</a></span></span></figcaption>
      </figure><p><span>July 2, 2025</span><strong>Updated <span>8:15 p.m. ET</span></strong></p>
      <p>Re<em>open</em> the <a href="/map">map⁠<span>(opens in a new window)</span></a>.</p></div>`;
    const first = prepareReaderContent(saved, "https://example.test");
    const page = document.createElement("div");
    page.innerHTML = first.html;
    expect(page.querySelector("figcaption")?.textContent).toBe("The last boat. Credit: River Desk");
    expect(page.querySelector("figcaption a")?.getAttribute("href")).toBe("/photos");
    expect(page.querySelector("p")?.textContent).toBe("July 2, 2025 · Updated 8:15 p.m. ET");
    expect(page.querySelector("strong")?.textContent).toBe("Updated 8:15 p.m. ET");
    expect(page.querySelector("p:last-child")?.textContent).toBe("Reopen the map.");
    expect(first.images).toEqual(["https://example.test/pier"]);
    expect(prepareReaderContent(first.html, "https://example.test").html).toBe(first.html);
  });

  it("trims only terminal controls, including stripped forms, before the archived notes", () => {
    const library = {};
    const origin = "https://example.test";
    const story = '<p>Despite the storm, the midnight ferry carried all of the passengers safely across the harbor.</p>';
    const ref = '<p>Lee wrote the field report.<sup><a data-keep-ref="1">1</a></sup></p>';
    const survey = '<div><p>Did you travel?</p><p>0 words</p><p>What time?</p><p>0 words</p><p>Submit under our terms.</p></div>';
    const bio = '<div><p>Ana Ruiz covers transportation for the local paper.</p></div>';
    const print = '<div><p>A version of the story appeared in print, page</p><p>6</p><p><a href="/buy">Reprints</a> | <a href="/join">Subscribe</a></p></div>';
    const offer = '<div><p>Get a trial.</p><p>Add a subscription.</p><p>Special offer.</p></div>';
    const note = '<div data-keep-note="1"><p>Last crossing was in April.</p></div>';
    const saved = story + ref + survey + bio + print + offer + note;
    const fixed = prepareReaderContent(saved, origin, false, library, "Ana Ruiz");
    expect(fixed.html).toContain("Lee wrote the field report.");
    expect(fixed.html).not.toMatch(/Ana Ruiz|Reprints|Subscribe|0 words|trial/);
    expect(fixed.notes.get("1")).toContain("Last crossing");
    expect(prepareReaderContent(saved, origin, false, library, "Lee Park").html).toContain("Ana Ruiz");
    expect(prepareReaderContent(saved + "<p>Correction: the ferry left at noon.</p>", origin, false, library, "Ana Ruiz").html)
      .toContain("Correction: the ferry left at noon.");
    const corrected = print.replace("<p>6</p>", "<p>Correction: the ferry arrived earlier.</p>");
    expect(prepareReaderContent(story + corrected, origin).html).toContain("the ferry arrived earlier");
  });

  it("separates compact metadata and keeps the spacer outside the linked runs", () => {
    const saved = '<p>July 2, 2025<b>Updated</b><a href="/when">08:15</a></p><p>Updated:4:51 p.m.</p>' +
      '<figure><figcaption><span>Harbor.</span><span>Credit...Studio</span></figcaption></figure>' +
      '<p>Updated2025 software</p><p><code>2025Updated12:45</code></p>' +
      '<table><tbody><tr><td><p>2025Updated12:45</p></td></tr></tbody></table>';
    const origin = "https://example.test";
    const result = prepareReaderContent(saved, origin);
    const page = document.createElement("div");
    page.innerHTML = result.html;
    expect([...page.querySelectorAll("p, figcaption")].map(el => el.textContent)).toEqual([
      "July 2, 2025 · Updated 08:15", "Updated: 4:51 p.m.", "Harbor. Credit: Studio",
      "Updated2025 software", "2025Updated12:45", "2025Updated12:45",
    ]);
    expect(page.querySelector("b")?.textContent).toBe("Updated");
    expect(page.querySelector("a")?.textContent).toBe("08:15");
    expect(prepareReaderContent(result.html, origin).html).toBe(result.html);
  });

  it("leaves existing boundaries, code, split words, source lists and actual prose alone", () => {
    const original = [
      "<p>July 2, 2025 · Updated 8:15 p.m.</p>",
      "<p>Co<span>operate</span> H<sub>2</sub>O 10<sup>2</sup> 東京<b>湾</b>。</p>",
      "<blockquote><p>2025Updated 09:00</p></blockquote>",
      "<pre>2025Updated 09:00</pre>",
      "<figure><figcaption>Already spaced. <em>Credit: Studio</em></figcaption></figure>",
      "<p>Our reporting explains how the subscription offer led to a change of ownership and a new route.</p>",
      "<p>Text size</p><p>What did they say?</p><p>0 words</p><p>0 words</p>",
      "<p>Ana Ruiz covers the map with a piece of tracing paper.</p>",
    ].join("");
    expect(prepareReaderContent(original, "https://example.org", false, {}, "Ana Ruiz").html).toBe(original);
  });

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

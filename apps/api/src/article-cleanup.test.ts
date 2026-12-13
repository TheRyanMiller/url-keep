import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { cleanArticleHtml, preparePage } from "./article-cleanup";

const clean = (html: string, title: string | null = "Ferry night service") =>
  cleanArticleHtml(html, { title, author: "Ana Ruiz" });

describe("article cleanup", () => {
  it("keeps ordinary sentences that look like labels or promotions", () => {
    const html = [
      "<p>By noon, the line stretched around the block.</p>",
      "<p>Updated rates take effect Monday.</p>",
      "<p>He paused to continue reading the letter before he answered.</p>",
      "<p>Read the fine print before you sign anything at the terminal.</p>",
      "<p>The authority said it would subscribe riders to a newsletter about delays, which drew complaints.</p>",
      "<p>The ferry schedule changed again this week, and riders noticed. Subscribe to continue reading.</p>",
      "<blockquote><p>Advertisement</p></blockquote>",
    ].join("");
    expect(clean(html)).toBe(html);
  });

  it("drops the repeated headline, byline and dateline only at the top", () => {
    const story = "<p>" + "The ferry runs late now. ".repeat(8) + "</p>";
    expect(
      clean(`<h2>Ferry night service</h2><p>By Ana Ruiz</p><p>Posted on 3 May 2026</p>${story}<p>Ana Ruiz</p>`),
    ).toBe(`${story}<p>Ana Ruiz</p>`);
  });

  it("drops repeated captions and photos", () => {
    const figure = '<figure><img src="https://x.example/a.jpg"><figcaption>The north pier at dusk.</figcaption></figure>';
    expect(clean(figure + figure)).toBe(figure);
  });

  it("never removes a mislabeled box that holds the story", () => {
    const { document } = parseHTML(
      `<html><body><div class="related-content"><p>${"Story text here. ".repeat(60)}</p></div>
       <div class="related-links"><a href="/a">Other story</a></div></body></html>`,
    );
    preparePage(document);
    expect(document.body.textContent).toContain("Story text here.");
    expect(document.body.textContent).not.toContain("Other story");
  });
});

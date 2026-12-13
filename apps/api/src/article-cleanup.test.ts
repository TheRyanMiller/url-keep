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

  it("keeps a caption written as a paragraph inside the caption", () => {
    const figure =
      '<figure><img src="https://x.example/a.jpg"><figcaption><div><p>The north pier at dusk, before the storm. ' +
      "<span>Credit: Harbor Desk</span></p></div></figcaption></figure>";
    expect(clean(figure)).toBe(figure);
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

  it("keeps a short story in a mislabeled box and still drops promotions beside it", () => {
    const story = "The pier reopens Friday after a month of repairs to its pilings. ".repeat(4);
    const { document } = parseHTML(
      `<html><body><div class="post related-tags"><p>${story}</p></div>
       <div class="related-stories"><p><a href="/a">Bridge repairs begin across the bay this week</a></p>
       <p><a href="/b">Night buses return to the far shore next month</a></p></div>
       <div class="ad-container"><p>Advertisement</p></div></body></html>`,
    );
    preparePage(document);
    const text = document.body.textContent ?? "";
    expect(text).toContain("The pier reopens Friday");
    expect(text).not.toContain("Bridge repairs begin");
    expect(text).not.toContain("Advertisement");
  });

  it("removes nothing by name from a page without paragraphs", () => {
    const { document } = parseHTML(
      `<html><body><div class="related-post">A post written without paragraph tags.</div></body></html>`,
    );
    preparePage(document);
    expect(document.body.textContent).toContain("A post written without paragraph tags.");
  });
});

import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { cleanArticleHtml, preparePage } from "./article-cleanup";
import { extractReadableSnapshot } from "./extraction";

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

// The whole path a saved page takes. Each case is text Readability keeps on its own.
const filler = Array.from(
  { length: 12 },
  (_, i) =>
    `<p>The committee reviewed the harbor proposal in detail and asked for changes before the vote. Part ${i} of the account continues here.</p>`,
).join("");
const read = (body: string) =>
  extractReadableSnapshot({
    documentHtml: `<!doctype html><html><head><title>Harbor budget</title></head><body><article><h1>Harbor budget</h1>${filler}${body}${filler}</article></body></html>`,
    baseUrl: "https://example.com/harbor-budget",
  }).contentHtml;

describe("cleanup of a saved page", () => {
  it("keeps the photo, caption and credit together through nested media containers", () => {
    const html = read(`
      <figure>
        <div><div class="story-media" role="img"><!--start--><picture>
          <source srcset="/beacon.gif" width="1" height="1">
          <source type="image/jpeg" srcset="/pier.jpg" width="1050" height="700">
          <img loading="lazy" src="/small.jpg" width="400" height="300" alt="The pier">
        </picture><!--end--></div></div>
        <div><p><span class="photo-caption">A pier in fog.</span> <span class="credit">Harbor Desk</span></p></div>
      </figure>
      <figure>
        <div class="media" aria-hidden="true"><img src="/crossing.jpg" alt=""></div>
        <figcaption>The crossing at sunset.</figcaption>
      </figure>`);
    const { document } = parseHTML(`<html><body>${html}</body></html>`);
    const photos = [...document.querySelectorAll("figure img")];
    expect(photos.map((img) => img.getAttribute("src"))).toEqual([
      "https://example.com/pier.jpg",
      "https://example.com/crossing.jpg",
    ]);
    expect(photos[0].getAttribute("alt")).toBe("The pier");
    expect(photos[0].getAttribute("width")).toBe("1050");
    expect(photos[0].getAttribute("height")).toBe("700");
    expect([...document.querySelectorAll("figure figcaption")].map((el) => el.textContent)).toEqual([
      "A pier in fog. Harbor Desk",
      "The crossing at sunset.",
    ]);
  });

  it("keeps sections a phone layout folds away until they are searched for or tapped", () => {
    const html = read(`
      <h2>Geology</h2>
      <section hidden="until-found"><p>The ore lies in a seam below the harbor wall, and nowhere else on the coast.</p></section>
      <section hidden><p>Draft notes that the page never shows.</p></section>`);
    expect(html).toContain("The ore lies in a seam below the harbor wall");
    expect(html).not.toContain("Draft notes");
  });

  it("does not unwrap hidden photos, tracking pixels, links or unrelated prose", () => {
    const html = read(`
      <figure><div hidden><img src="/hidden.jpg"></div>
        <div style="display: none"><img src="/unused.jpg"></div>
        <div class="media"><img width="1" height="1" src="/tiny.gif"></div>
        <a href="/full"><picture><img src="/real.jpg"></picture></a>
        <p>The passengers walked home after leaving the ferry.</p>
      </figure>`);
    expect(html).not.toMatch(/hidden\.jpg|unused\.jpg|tiny\.gif|figcaption/);
    expect(html).toContain('href="https://example.com/full"');
    expect(html).toContain('src="https://example.com/real.jpg"');
    expect(html).toContain("The passengers walked home");
  });

  it("collapses matching mobile and desktop text, preserving different material and ordinary refrains", () => {
    const line = "<figure><div><p>The ferry returned before dawn.</p></div></figure>";
    const html = read(`
      <div class="note-mobile">${line}</div><div class="note-desktop">${line}</div>
      <div class="desktop"><p>The route continues north.</p></div><div class="mobile"><p>The route continues south.</p></div>
      <div class="mobile"><p>The ferry schedule is available on the <a href="/one">map</a>.</p></div>
      <div class="desktop"><p>The ferry schedule is available on the <a href="/two">map</a>.</p></div>
      <p>The sea is calm.</p><p>The sea is calm.</p>`);
    expect(html.match(/The ferry returned before dawn/g)).toHaveLength(1);
    expect(html).toContain("continues north");
    expect(html).toContain("continues south");
    expect(html).toContain('href="https://example.com/one"');
    expect(html).toContain('href="https://example.com/two"');
    expect(html.match(/The sea is calm/g)).toHaveLength(2);
  });

  it.each([
    ["a heading whose id starts like an ad slot", '<h2 id="ad-hoc-queries">Ad hoc queries</h2>', "Ad hoc queries"],
    [
      "a recommendation with an interface-like heading",
      '<div class="recommendation"><h2>Comments</h2><p>The board recommends keeping the ferry open until midnight.</p></div>',
      "The board recommends",
    ],
    [
      "revenue next to a tool label",
      '<div class="advertising-revenue"><p>Revenue rose by 11%.</p><p>Share</p></div>',
      "Revenue rose by 11%",
    ],
    [
      "a command wrapped in a paragraph in a mixed list",
      "<ul><li><p>Save</p></li><li><p>Print</p></li><li><p>Export a PDF</p></li></ul>",
      "Print",
    ],
    [
      "a descriptive label on a new-window link",
      '<p>Access the <a href="/budget" target="_blank">PDF<span class="sr-only"> of the final budget</span></a> for details.</p>',
      "of the final budget",
    ],
    ["a heading about advertising", '<h2 id="advertising-revenue">Advertising revenue</h2>', "Advertising revenue"],
    ["a heading about newsletters", '<h2 id="newsletter-economics">Newsletter economics</h2>', "Newsletter economics"],
    [
      "prose in a box named for a recommendation",
      '<div class="recommendation"><p>The panel wants fees capped at two percent, which the agency has resisted for years.</p></div>',
      "capped at two percent",
    ],
    [
      "a heading inside that box",
      '<div class="recommendation"><h3>First finding</h3><p>Cap the fees.</p></div>',
      "First finding",
    ],
    ["a short figure in a box named for advertising", '<div class="advertising-revenue"><p>Revenue: $4.2 billion</p></div>', "$4.2 billion"],
    ["a paragraph with a trending class", '<p class="trending-up">Prices are trending up across the region for the fourth straight quarter.</p>', "fourth straight quarter"],
    ["prose without paragraph tags", '<div class="trending-topics">Fares rose twice this year and riders noticed both times.</div>', "riders noticed both times"],
    [
      "a table named for recommendations",
      '<table class="recommended-settings"><tr><th>Setting</th><th>Value</th></tr><tr><td>Cache size</td><td>512 MB</td></tr></table>',
      "512 MB",
    ],
    ["code with an ad-like id", '<pre id="ad-hoc-example">select count(*) from fares</pre>', "select count(*) from fares"],
    ["a sentence that opens with More", "<p>More than half of voters — 56% — said they approve of the plan.</p>", "56%"],
    ["a sentence that opens with Watch", "<p>Watch: the moment the bridge reopened to traffic.</p>", "bridge reopened"],
    ["a citation that opens with Read", "<p>Read: the full text of the ruling (PDF).</p>", "full text of the ruling"],
    [
      "menu words in a list of commands",
      "<p>The File menu has four commands.</p><ul><li>Open</li><li>Save</li><li>Print</li><li>Close</li></ul>",
      "<li>Save</li><li>Print</li>",
    ],
    ["a section called Comments", "<h2>Comments</h2><p>A comment starts with two slashes and runs to the end of the line.</p>", "<h2>Comments</h2>"],
    [
      "a refrain",
      "<p>And miles to go before I sleep,</p><p>And miles to go before I sleep.</p>",
      "<p>And miles to go before I sleep,</p><p>And miles to go before I sleep.</p>",
    ],
  ])("keeps %s", (_name, html, kept) => {
    expect(read(html)).toContain(kept);
  });

  it("keeps a section heading that starts with By", () => {
    const html = `<h2>By Design</h2><p>${"The building was planned around its courtyard. ".repeat(8)}</p>`;
    expect(clean(html)).toBe(html);
  });

  it.each([
    [
      "a list of other stories",
      '<div class="related-stories"><h3>Related</h3><ul><li><a href="/a">Council delays vote on transit plan</a></li><li><a href="/b">Mayor defends budget</a></li></ul></div>',
      "Council delays vote",
    ],
    [
      "a sign-up box",
      '<div class="newsletter-signup"><h3>The Morning</h3><p>Sign up for our newsletter and get the top stories delivered to your inbox.</p><form><input type="email"><button>Subscribe</button></form></div>',
      "The Morning",
    ],
    ["an ad slot", '<div class="ad-container"><span>Advertisement</span><iframe src="https://ads.example/x"></iframe></div>', "Advertisement"],
    ["a line that only points to another story", '<p>Read more: <a href="/b">Mayor defends the harbor budget</a></p>', "Mayor defends"],
    ["a prompt where the text stops", "<p>Subscribe to continue reading.</p>", "Subscribe to continue"],
  ])("removes %s", (_name, html, gone) => {
    expect(read(html)).not.toContain(gone);
  });
});

it("drops only an exact nearby pull quote and preserves real quotations and refrains", () => {
  const line = "The ferries were never meant to sail this late in the season, but they kept the island supplied.";
  const { document } = parseHTML(`<html><body><article>
    <p>She told me. ${line}</p>
    <blockquote class="pull-quote"><p>${line}</p></blockquote>
    <blockquote><p>${line}</p></blockquote>
    <p>${line}</p><blockquote class="featured" cite="/source"><p>${line}</p></blockquote>
    <p>${line}</p><blockquote class="featured"><p>${line} Twice.</p></blockquote>
    <p>${line}</p><blockquote class="pullquote"><a href="/source">${line}</a></blockquote>
  </article></body></html>`);
  preparePage(document);
  expect(document.querySelector(".pull-quote")).toBeNull();
  expect(document.querySelectorAll("blockquote")).toHaveLength(4);
  expect(document.querySelectorAll("article > p")).toHaveLength(4);
});

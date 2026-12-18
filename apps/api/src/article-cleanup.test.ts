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
      "<p>A ticket sent to your inbox remains valid even if you cannot reach the network at the pier.</p>",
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

  it("keeps repeated captions on different photos and the same photo with a new annotation", () => {
    const a = '<figure><img src="/a"><figcaption>The north pier at dusk.</figcaption></figure>';
    const b = a.replace("/a", "/b");
    const c = a.replace("dusk", "high tide");
    const story = "<p>The north pier at dusk.</p>";
    expect(clean(a + b + story + c)).toBe(a + b + story + c);
  });

  it("protects dated corrections, quoted text, captions, tables, notes and source lists", () => {
    const html = [
      "<p>Updated May 12, 2024 to correct the name of the ship.</p>",
      "<blockquote><p>By Ana Ruiz</p></blockquote>",
      "<figcaption>Posted on 3 May 2026</figcaption>",
      "<table><tr><td><p>Published Sept. 7, 2025</p></td></tr></table>",
      '<p><img src="/file">Print</p>',
      '<h3>Recommended reading</h3><ul><li><a href="/a">Proceedings of the board</a> (archived).</li></ul>',
      '<div data-keep-note="2"><p>Share</p></div>',
    ].join("");
    expect(clean(html)).toBe(html);
  });

  it("drops complete metadata lines, including multiple timestamps, only in the opening", () => {
    const story = "<p>The crew expected to reach the harbor before sunset.</p>";
    const dated = "<p>Updated: Fri 8:31 PM, Feb 17, 2023</p>";
    expect(clean("<p>Posted Nov 19, 6:51 AM;Updated Nov 19, 6:55 AM</p>" + dated + story + dated))
      .toBe(story + dated);
  });

  it("stops a trailing recommendation list at any other material", () => {
    const refs = '<p>You may also like…</p><p><a href="/a">Crossings</a></p><p><a href="/b">Docks</a></p>';
    const body = "<p>The proposed routes follow the original shipping channel.</p>";
    expect(clean(body + refs)).toBe(body);
    expect(clean(refs + body)).toBe(refs + body);
    expect(clean(body + refs + '<div data-keep-note="1">Source</div>')).toContain("Source");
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
  it("keeps the caption, linked credit and separate update time after stripping publisher markup", () => {
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/story",
      documentHtml: `<html><body><article><h1>Night crossing</h1>
        <figure><img src="/harbor.jpg"><figcaption>
          <span>The last boat.</span><span><span>Credit...</span><a href="/photos">River Studio</a></span>
        </figcaption></figure>
        <p><time datetime="2025-07-02">July 2, 2025</time><span>Updated <time>8:15 p.m. ET</time></span></p>
        ${filler}</article></body></html>`,
    });
    expect(result.publishedDate).toBe("2025-07-02");
    expect(result.textContent).toContain("The last boat. Credit: River Studio July 2, 2025 · Updated 8:15 p.m. ET");
    expect(result.contentHtml).toContain('href="https://example.org/photos"');
    expect(result.contentHtml).not.toContain("<time");
  });

  it("respects spacing between blocks, inside words, in links, and around entities", () => {
    const snapshot = extractReadableSnapshot({
      baseUrl: "https://example.org/",
      documentHtml: `<html><body><article><h1>Reading</h1>${filler}
        <p><strong>Co</strong>operate &amp; re<em>open</em> <a href="/here">here</a>.<br>Next line.</p><p>東京<span>湾</span>。</p>
        <table><tr><th>North</th><th>South</th></tr><tr><td>One</td><td>Two</td></tr></table>
        ${filler}</article></body></html>`,
    });
    expect(snapshot.textContent).toContain("Cooperate & reopen here. Next line. 東京湾。 North South One Two");
  });

  it("distinguishes navigation, print tools and hover cards from the story and footnotes", () => {
    const menu = '<a href="/a">A story</a><a href="/b">Another story</a><a href="/c">More news</a>';
    const html = read(`
      <nav aria-label="Breadcrumb"><a href="/">Home</a><a href="/news">Latest news</a></nav>
      <div class="print-header"><img src="/paper.jpg"><span>https://example.com/printed</span></div>
      <ul class="print-tools"><li>Order Reprints</li><li>Print Article</li></ul>
      <p>The mayor <a href="/profile">Ana</a><span class="hovercard">${menu}</span> backed the proposal.</p>
      <p>Source<sup><a href="#fn1">1</a><span role="tooltip">Details from the board. ${menu}</span></sup>.</p>
      <div class="author-bio"><h3>About the author</h3><a href="/other">Our reporter</a></div>
      <div class="author-profile"><p>The official was elected in April. Her term ends next year.</p></div>
      <template><p>An unpublished headline</p></template>
      <footer><p>A correction was issued by the agency.</p></footer>`);
    expect(html).not.toMatch(/Latest news|paper.jpg|example.com\/printed|Order Reprints|Print Article|Our reporter|unpublished/);
    expect(html).toContain("Ana</a> backed the proposal.");
    expect(html).toContain("The official was elected");
    expect(html).toContain('data-keep-note="1"');
    expect(html.match(/Another story/g)).toHaveLength(1);
    expect(html).toContain("A correction was issued");
  });

  it("keeps prose on both sides of a linked carousel, including nested layout wrappers", () => {
    const p = (word: string) => `<div data-pos="4"><div class="content"><p>${word} ${"A pilot guides the ferry safely under the bridge. ".repeat(6)}</p></div></div>`;
    const cards = '<section data-component="related-stories"><ul>' +
      [1, 2, 3].map(i => `<li><a href="/other${i}"><img src="/other${i}.jpg">Unrelated news</a></li>`).join("") +
      '</ul></section>';
    const html = read(p("Upstream") + p("Midstream") + cards + p("Downstream") +
      '<div hidden><div><p>Not visible</p></div></div><div>Section lead<div><p>Section end</p></div></div>');
    for (const word of ["Upstream", "Midstream", "Downstream", "Section lead", "Section end"]) expect(html).toContain(word);
    expect(html).not.toMatch(/Not visible|Unrelated news|other1.jpg/);
  });

  it("recovers dividers supplied by CSS or hidden from assistive technology", () => {
    const { document } = parseHTML(`<html><body>
      <p><time>July 2, 2025</time><span aria-hidden="true">•</span><time>8:15</time></p>
      <p><time>July 2, 2025</time><time>8:15</time></p>
      <p><b>Published:</b><time>8:15</time></p>
      <p><time>7</time>–<time>8</time></p>
      <blockquote><time>1</time><time>2</time></blockquote>
    </body></html>`);
    preparePage(document);
    expect([...document.querySelectorAll("p, blockquote")].map(p => p.textContent)).toEqual([
      "July 2, 2025 · 8:15", "July 2, 2025 · 8:15", "Published: 8:15", "7–8", "12",
    ]);
  });

  it("requires a matching byline and a follow control to remove a profile fragment", () => {
    const popover = '<aside aria-hidden="true">Follow</aside>';
    const { document } = parseHTML(`<html><head><meta name="author" content="Ana Ruiz"></head><body>
      <button>Ana Ruiz</button>${popover}<span>covers ferries and shipping.</span>
      <button>Lee Park</button>${popover}<span>covers the crates with blankets.</span>
      <p>Follow topics and authors</p><ul><li>${popover}Daily news</li></ul>
      <p>Follow topics in the curriculum</p><ul><li>Overview</li><li>Course outline</li></ul>
    </body></html>`);
    preparePage(document);
    expect(document.body.textContent).toContain("covers the crates");
    expect(document.body.textContent).toContain("Course outline");
    expect(document.body.textContent).not.toMatch(/covers ferries|Daily news/);
  });

  it("keeps a blog footer's editorial notes in order without lifting site tools and hidden messages", () => {
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/",
      documentHtml: '<html><body><div class="entry-content">' + filler +
        '<footer><div><p>Correction: the ferry left at six.</p></div>' +
        '<section><p>Editor’s note: service resumes Monday.</p></section>' +
        '<div hidden><p>Correction: hidden draft.</p></div><nav><p>Correction: navigation</p></nav></footer></div>' +
        '<footer><p>Correction: site-wide message.</p></footer></body></html>',
    });
    expect(result.textContent).toContain("Correction: the ferry left at six. Editor’s note: service resumes Monday.");
    expect(result.textContent).not.toMatch(/draft|navigation|site-wide/);
  });

  it("drops gallery counters and caption toggles only when marked as controls", () => {
    const html = read(`<figure><img src="/a"><figcaption><span class="count">1<span>of</span>4</span><span>The docks.</span><span itemprop="creditText">Water Desk</span></figcaption></figure>
      <div class="caption"><p>Map <b class="credit">River Desk</b><b class="hide-caption">hide caption</b></p></div>
      <div class="caption-full"><p>Two bridges over the water.</p></div><div class="caption-truncated"><p>Two bridges…</p></div>
      <p>1 of 4</p>`);
    expect(html).not.toMatch(/hide caption|Two bridges…|<span>of<\/span>/);
    expect(html).toContain("Two bridges over the water.");
    expect(html).toContain("1 of 4");
    const { document } = parseHTML(`<html><body>${html}</body></html>`);
    expect(document.querySelector("figcaption")?.textContent).toBe("The docks. Water Desk");
  });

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

  it("recovers responsive step photos from ratio placeholders, keeping the caption by the correct photo", () => {
    const picture = '<img src="data:image/gif;base64,AAA" width="3" height="2" alt="Tying the knot" ' +
      'data-srcset="/images/knot.jpg?crop=3,2 360w,/medium.jpg 1200w,/full.jpg 2400w">';
    const html = read(`<div><a name="step1"></a><a href="/large">${picture}</a>
      <div class="step-caption"><a href="#step1">#</a><b>First loop.</b><span class="credit">Harbor Desk</span></div></div>
      <div>${picture.replace('width="3"', 'width="1"').replace("medium", "pixel")}</div>
      <div><img src="/map.jpg">This is a separate passage.<p class="caption">Read the tides below.</p></div>`);
    const { document } = parseHTML(`<html><body>${html}</body></html>`);
    expect(document.querySelectorAll("figure")).toHaveLength(1);
    const photo = document.querySelector("figure a img")!;
    expect(photo.getAttribute("src")).toBe("https://example.com/medium.jpg");
    expect(photo.parentElement?.getAttribute("href")).toBe("https://example.com/large");
    expect([photo.getAttribute("width"), photo.getAttribute("height")]).toEqual(["1200", "800"]);
    expect(document.querySelector("figcaption")?.textContent).toBe("First loop. Harbor Desk");
    expect(html).not.toContain("pixel.jpg");
    expect(html).toContain("separate passage");
  });

  it("merges alternate screen crops only with matching labels and responsive classes", () => {
    const pair = '<img width="900" class="sm:hidden" src="/wide" alt="Pier"><img width="300" class="md:hidden lg:hidden" src="/small" alt="Pier">';
    const html = read('<figure>' + pair + '</figure><figure>' + pair.replace('small" alt="Pier', 'other" alt="Ferry') + '</figure>');
    expect(html).toContain("/wide");
    expect(html).not.toContain("/small");
    expect(html).toContain("/other");
  });

  it("uses explicit default lazy images and falls back when the crop map is invalid or ambiguous", () => {
    const html = read(`<figure><img data-src='{"default":{"src":"//images.example.org/pier.jpg"},"large":{"src":"/unused"}}'></figure>
      <figure><img data-src='{"default":"/boat.jpg"}'></figure>
      <figure><img data-src='{"small":"/unused"}' src="/docks.jpg"></figure>
      <figure><img data-src="{broken" src="/harbor.jpg"></figure>`);
    const { document } = parseHTML(`<html><body>${html}</body></html>`);
    expect([...document.querySelectorAll("img")].map(img => img.getAttribute("src"))).toEqual([
      "https://images.example.org/pier.jpg", "https://example.com/boat.jpg",
      "https://example.com/docks.jpg", "https://example.com/harbor.jpg",
    ]);
  });

  it("recognizes localized tools by their controls and preserves ordinary links and disclosures", () => {
    const categories = '<a rel="category" href="/a">Fähren</a>, <a rel="category" href="/b">Hafen</a>, <a rel="category" href="/c">Termine</a>';
    const input = '<form><input type="email"><button type="submit">Anmelden</button>' +
      '<p class="error">E-Mail fehlt</p><p role="alert">Bitte erneut versuchen</p></form>';
    const { document } = parseHTML(`<html><body><article>${filler}
      <p class="post-categories">${categories}</p>
      <p class="post-categories">See chapter four for ${categories}.</p>
      <div class="newsletter-box"><div>Tipps in Ihrem Postfach</div>${input}</div>
      <a class="print-button" href="/print/1"><svg></svg>Drucken</a>
      <a class="print-button" href="/guide.pdf"><svg></svg>Guide PDF</a>
      <p class="ad-disclosure">The writer received a complimentary ticket.</p>
      <aside><div class="popularList"><ul>${'<li><a href="/more">Neueste Beiträge</a></li>'.repeat(5)}</ul></div></aside>
      <div class="teaser-collection"><h2>Siehe auch</h2>
        ${'<div class="news-card"><img src="/preview"><h3><a href="/other">Other articles</a></h3></div>'.repeat(3)}</div>
      </article></body></html>`);
    preparePage(document);
    expect(document.querySelectorAll("p.post-categories")).toHaveLength(1);
    expect(document.body.textContent).toContain("See chapter four");
    expect(document.body.textContent).toContain("Guide PDF");
    expect(document.body.textContent).toContain("complimentary ticket");
    expect(document.body.textContent).not.toMatch(/Postfach|Drucken|E-Mail fehlt|Neueste Beiträge|Siehe auch/);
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
    [
      "an email form with linked terms",
      '<div class="email-signup"><div>Ferry news in your inbox every morning.</div>' +
      '<form><input type="email"><button>Sign up</button></form><footer><p>Read the ' +
      '<a href="/privacy">Privacy policy</a> and <a href="/terms">Terms</a>.</p></footer></div>',
      "Ferry news in your inbox",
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

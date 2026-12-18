import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { testDatabase } from "./test-database";
import {
  countWords,
  decodeArticleSource,
  extractReadableSnapshot,
  runBookmarkExtraction,
  scopeDocumentToSingleArticle,
} from "./extraction";
import { nowIso } from "./utils";
import type { BookmarkRecord } from "./types";

function makeBookmark(): BookmarkRecord {
  const now = nowIso();
  return {
    id: "bookmark-1",
    userId: "user-1",
    url: "https://example.com/article",
    normalizedUrl: "https://example.com/article",
    bucket: "reading",
    title: "example.com",
    titleSource: "fallback",
    imageUrl: null,
    siteName: null,
    savedVia: "web",
    createdAt: now,
    updatedAt: now,
    extractionStatus: null,
  };
}

describe("runBookmarkExtraction", () => {
  it("decodes split server responses using the declared encoding without changing browser captures", async () => {
    const store = testDatabase();
    const bookmark = makeBookmark();
    store.insertBookmark(bookmark);
    const html = '<html><head><!-- <meta charset="utf-8"> --><meta charset="windows-1252"></head><body>' +
      '<article><h1>Le café</h1><p>' + "Le café du port est ouvert du lundi au samedi. ".repeat(8) +
      '</p></article></body></html>';
    const bytes = Buffer.from(html, "latin1");
    const result = await runBookmarkExtraction({
      store, bookmark,
      fetchImpl: async () => new Response(new ReadableStream({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 17) controller.enqueue(bytes.subarray(i, i + 17));
          controller.close();
        },
      }), { headers: { "Content-Type": "text/html" } }),
    });
    expect(result.contentHtml).toContain("Le café du port");
    expect(extractReadableSnapshot({ documentHtml: html, baseUrl: bookmark.url }).contentHtml).toBe(result.contentHtml);
  });

  it("uses a byte order mark before the header and the header before a meta declaration", () => {
    const line = '<meta charset="iso-8859-1">Café — 東京';
    expect(decodeArticleSource(Buffer.from(line), "text/html")).toBe(line);
    expect(decodeArticleSource(Buffer.from(line), 'text/html; Charset="utf-8"')).toBe(line);
    expect(decodeArticleSource(Buffer.from("\uFEFF" + line, "utf16le"), "text/html; charset=utf-8")).toBe(line);
    expect(decodeArticleSource(Buffer.from("\uFEFF" + line), "text/html; charset=latin1")).toBe(line);
    expect(decodeArticleSource(Buffer.from('<meta charset="unknown">東京'), "text/html; charset=unknown")).toContain("東京");
    const meta = '<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">';
    expect(decodeArticleSource(Buffer.from(meta + "Grüße", "latin1"), "text/html")).toBe(meta + "Grüße");
    const legacy = meta.toUpperCase();
    expect(decodeArticleSource(Buffer.from(legacy + "Grüße", "latin1"), "text/html")).toBe(legacy + "Grüße");
  });

  it("counts words in unspaced prose when deciding whether an article could be a teaser", () => {
    const line = "港では毎日多くの船が出発します。";
    expect(countWords(line)).toBeGreaterThan(3);
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/ships",
      documentHtml: '<html><head><script type="application/ld+json">{"@type":"Article","isAccessibleForFree":false}</script></head>' +
        '<body><article><h1>船の運航</h1><p>' + line.repeat(55) + "</p></article></body></html>",
    });
    expect(result.wordCount).toBeGreaterThan(100);
    expect(result.preview).toBe(false);
  });

  it("isolates a single marked story from a feed of linked headline cards", () => {
    const story = '<article><h2 itemprop="headline">Ferry service</h2>' +
      ("<p>" + "Sailings return when the tide falls. ".repeat(5) + "</p>").repeat(4) + "</article>";
    const cards = '<article><h2><a href="/item">Other news</a></h2><p>One sentence.</p></article>'.repeat(12);
    const { document } = parseHTML("<html><body>" + cards + story + cards + "</body></html>");
    expect(scopeDocumentToSingleArticle(document)).toBe(true);
    expect(document.body.textContent).not.toContain("Other news");
    expect(document.body.querySelectorAll("p")).toHaveLength(4);
    const multiple = parseHTML("<html><body>" + story + story + cards + "</body></html>").document;
    expect(scopeDocumentToSingleArticle(multiple)).toBe(false);
  });

  it("prefers a short report matching the page metadata to longer account dialogs marked as articles", () => {
    const summary = "The ferry plan passed by one vote. The port will post the revised route and timetable tomorrow afternoon.";
    const modal = '<article><form><input type="email">' +
      '<p>There was a problem with this registration. Please try another email address.</p>'.repeat(13) + "</form></article>";
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/",
      documentHtml: `<html><head><meta property="og:title" content="Ferry vote">
        <meta name="description" content="${summary}"></head><body>
        <main><article><h1>Ferry vote</h1><article><p>${summary}</p></article></article></main>
        ${modal}${modal}</body></html>`,
    });
    expect(result.textContent).toBe(summary);
    const other = parseHTML(`<html><head><meta property="og:title" content="Ferry vote">
      <meta name="description" content="${summary}"></head><body>
      <main><article><h1>Ferry vote</h1><p>A different story.</p></article></main>${modal}</body></html>`);
    expect(scopeDocumentToSingleArticle(other.document)).toBe(false);
  });

  it("uses a publisher's no-script edition only for an otherwise empty body", () => {
    const prose = (word: string) => ("<p>" + (word + " service will continue on the harbor route. ").repeat(4) + "</p>").repeat(3);
    const read = (visible: string) => extractReadableSnapshot({
      baseUrl: "https://example.org/",
      documentHtml: `<html><body><article><h1>Sailing times</h1><div itemprop="articleBody">
        <script type="text/template">${prose("Template")}</script>
        <noscript>${prose("Fallback")}</noscript>${visible}</div></article></body></html>`,
    });
    const fallback = read("");
    expect(fallback.textContent.match(/Fallback/g)).toHaveLength(12);
    expect(fallback.textContent).not.toContain("Template");
    const article = read(prose("Visible"));
    expect(article.textContent.match(/Visible/g)).toHaveLength(12);
    expect(article.textContent).not.toMatch(/Template|Fallback/);
  });

  it("finds a labeled article body with an external headline without promoting hidden or script-padded cards", () => {
    const body = "<p>" + "The harbor district approved new evening ferry service. ".repeat(12) + "</p>";
    const hidden = "<div hidden><article><h1>Hidden draft</h1>" + body + "</article></div>";
    const padded = "<article><h1>Promotion</h1><script>" + "placeholder".repeat(70) + "</script></article>";
    const story = '<main><h1>Ferry service</h1><aside><article><div itemprop="articleBody">' + body + '</div></article></aside></main>';
    const { document } = parseHTML("<html><body>" + hidden + story + padded + "</body></html>");
    expect(scopeDocumentToSingleArticle(document)).toBe(true);
    expect(document.body.textContent).toContain("harbor district");
    expect(document.body.textContent).not.toMatch(/Promotion|draft/);
  });

  it("keeps the introduction, data and conclusion when a long table would win the article score", () => {
    const rows = Array.from({ length: 135 }, (_, i) =>
      `<tr><td>Stop number ${i} on the route to the outer harbor.</td><td>${i} boats</td></tr>`).join("");
    const prose = "<p>" + "The board spent its last meeting reviewing the feasibility of the five different route options. ".repeat(2) + "</p>";
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/report",
      documentHtml: `<html><body><article><h1>Ferry report</h1><p>Opening summary.</p>${prose.repeat(6)}
        <div><table><thead><tr><th>Stop</th><th>Fleet</th></tr></thead><tbody>${rows}</tbody></table></div>
        <p>The final vote will be held in June.</p></article></body></html>`,
    });
    expect(result.textContent).toContain("Opening summary.");
    expect(result.textContent).toContain("Stop number 134");
    expect(result.textContent).toContain("final vote");
    expect(result.contentHtml.match(/<td>/g)).toHaveLength(270);
  });

  it("keeps the body when metadata precedes the head or the source is just a fragment", () => {
    const body = "<p>First sailing.</p><p>" + "The new tug arrived in harbor this morning. ".repeat(14) +
      "</p><p>Last sailing.</p>";
    for (const documentHtml of [
      '<html><meta name="author" content="Ada Lee"><head><title>Harbor update</title></head><body>' +
        body + "</body></html>",
      body,
      "<html><body><article><h1>Harbor update</h1><html><body>" + body + "</body></html></article></body></html>",
    ]) {
      const result = extractReadableSnapshot({ documentHtml, baseUrl: "https://example.org/report" });
      expect(result.textContent).toMatch(/First sailing\..+Last sailing\./);
      expect(result.textContent.match(/new tug/g)).toHaveLength(14);
      if (documentHtml.includes("author")) expect(result.author).toBe("Ada Lee");
    }
  });

  it("reads unambiguous publication dates by the headline, never dates on recommended cards", () => {
    const snapshot = (date: string, lang = "en", head = "", extra = "") => extractReadableSnapshot({
      baseUrl: "https://example.org/harbor",
      documentHtml: `<html lang="${lang}"><head><title>Ferries</title>${head}</head><body>
        <article><div><div><p class="text-meta">${date}</p><a href="/news">News</a>${extra}</div>
          <div><h1>Ferries</h1></div></div>
          <p>${"There will be a ferry from the harbor every evening after the market closes. ".repeat(10)}</p>
          <div><a href="/other"><h2>Another route</h2><time datetime="2025-09-14">Sep 14</time></a></div>
        </article></body></html>`,
    });
    expect(snapshot("October 8, 2024").publishedDate).toBe("2024-10-08");
    expect(snapshot("4. März 2023", "de-DE").publishedDate).toBe("2023-03-04");
    expect(snapshot("7 de mayo de 2025", "es").publishedDate).toBe("2025-05-07");
    expect(snapshot("2024-02-29", "invalid_lang").publishedDate).toBe("2024-02-29");
    expect(snapshot("October 8, 2024", "en", '<meta property="article:published_time" content="2024-10-07">').publishedDate)
      .toBe("2024-10-07");
    for (const value of ["04/05/2025", "February 30, 2024", "Events", "Updated July 3, 2025"]) {
      expect(snapshot(value).publishedDate).toBeNull();
    }
    expect(snapshot("September 2, 2024", "en", "", '<span class="date">October 5, 2024</span>').publishedDate).toBeNull();
    expect(snapshot("News", "en", "", '<div hidden><time datetime="2024-10-06">Oct 6</time></div>').publishedDate).toBeNull();
    const cards = '<ul><li><h3><a href="/next">Next stop</a></h3><time datetime="2025-07-04">July 4</time></li></ul>';
    expect(snapshot("News", "en", "", cards).publishedDate).toBeNull();
    const byline = '<ul><li>Published <time dateTime="2024-03-04">March 4</time></li></ul>';
    expect(snapshot("News", "en", "", cards + byline).publishedDate).toBe("2024-03-04");
  });

  it("keeps section titles with scroll offsets without promoting hidden panels and feeds", () => {
    const paragraph = "<p>" + "The city will offer daily boat service to the market on the opposite shore. ".repeat(5) + "</p>";
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/harbor",
      documentHtml: `<html><head><title>Harbor crossings</title></head><body>
        <article><h1>Harbor crossings</h1>${paragraph}
          <div><div class="grid scroll-mt-(--offset)" id="first-crossing">
            <div><h2 class="text-xl scroll-mt-20"><span>1. First crossing</span></h2></div>
          </div></div>${paragraph}
          <h2 class="md:scroll-mt-[3.5rem]">A <em>longer</em> route</h2>${paragraph}
          <div class="scroll-margin-top"><h3>Final sailing</h3></div>${paragraph}
          <div class="sidebar scroll-mt-4"><h2>Market specials</h2></div>
          <div class="infinite-scroll"><div><h2>More from our partners</h2></div>
            <a href="/deals">Ticket deals</a></div>
          <h2 hidden class="scroll-mt-12">Draft heading</h2>
        </article></body></html>`,
    });
    const { document } = parseHTML(result.contentHtml);
    expect([...document.querySelectorAll("h2, h3")].map(h => h.textContent))
      .toEqual(["1. First crossing", "A longer route", "Final sailing"]);
    expect(result.contentHtml).toContain("<em>longer</em>");
    expect(result.textContent.match(/daily boat/g)).toHaveLength(20);
  });

  it("distinguishes a heading's own anchor slug from a related or sharing widget", () => {
    const paragraph = "<p>" + "Local riders can bring their bicycles aboard the ferry throughout the day. ".repeat(4) + "</p>";
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/harbor",
      documentHtml: `<html><head><title>Island history</title></head><body>
        <article><h1>Island history</h1>${paragraph}
          <div id="social-media"><div><h2>Social media</h2></div></div>${paragraph}
          <h2 id="how-to-share">How to share</h2>${paragraph}
          <h2 id="related-studies">Related studies</h2>${paragraph}
          <div id="social-widget"><h2>Follow our channels</h2><a href="/follow">Join us</a></div>
          <div id="related"><h2>Related</h2><a href="/new">Island guides</a></div>
        </article></body></html>`,
    });
    const { document } = parseHTML(result.contentHtml);
    expect([...document.querySelectorAll("h2")].map(h => h.textContent))
      .toEqual(["Social media", "How to share", "Related studies"]);
    expect(result.textContent).not.toMatch(/Follow our channels|Island guides/);
  });

  it("recovers a visible introduction once, without promoting metadata, photo descriptions or hidden text", () => {
    const description = "The early boat makes its first public crossing the morning after the July holiday.";
    const body = "<p>" + "The crew spent two weeks testing the new design. ".repeat(12) + "</p>";
    const snapshot = (header: string, extra = "") => extractReadableSnapshot({
      baseUrl: "https://example.org/update",
      documentHtml: `<html><head><meta name="description" content="${description}"></head>
        <body><article><header><h1>Summer ferry timetable</h1>${header}</header>
        <main>${body}${extra}</main></article></body></html>`,
    });
    const lead = "<p>" + description + "</p>";
    for (const extra of ["", lead]) {
      expect(snapshot(lead, extra).textContent.split(description)).toHaveLength(2);
    }
    expect(snapshot("").textContent).not.toContain(description);
    expect(snapshot('<div style="display:none">' + lead + "</div>").textContent).not.toContain(description);
    const photo = '<figure><img src="/img"><figcaption itemprop="description">' + description + "</figcaption></figure>";
    expect(snapshot(photo).contentHtml).not.toContain(lead);
    const teaser = snapshot(lead, "<p>Sign in to continue reading.</p>");
    expect(teaser.preview).toBe(true);
    expect(teaser.textContent).not.toContain(description);
  });

  it("drops sibling job listings outside a marked story, leaving in-story examples alone", () => {
    const listings = (label: string) => '<div class="jobs-list"><ul>' +
      ('<li><h3><a href="/a">' + label + '</a></h3><p>' + "Join the crew on our next voyage. ".repeat(5) +
        '</p></li>').repeat(6) + '</ul></div>';
    const body = "<p>" + "Ghost ships can sail on without a crew. ".repeat(12) + "</p>";
    const article = '<article><h1>Ships</h1><div itemprop="articleBody">' + body + listings("Featured vessel") +
      body + "</div>" + listings("Vacancies") + "</article>";
    const result = extractReadableSnapshot({ baseUrl: "https://example.org/", documentHtml: article });
    expect(result.textContent).toContain("Ghost ships");
    expect(result.textContent).toContain("Featured vessel");
    expect(result.textContent).not.toContain("Vacancies");
  });

  it("does not save consent controls, a repeated title and a menu as the story of an empty page", () => {
    const prompt = '<div class="consent-dialog"><p>' + "This site uses cookies to customize services. ".repeat(8) +
      '</p><button>Accept</button><button>Settings</button></div>';
    const heading = "The harbor authority announces a new service for the islands";
    const source = (text: string) => extractReadableSnapshot({
      baseUrl: "https://example.org/",
      documentHtml: `<html><body>${prompt}<p>${heading}</p><h1>${heading}</h1>
        <div itemprop="articleBody"></div><nav>${'<a href="/">News</a>'.repeat(40)}</nav>${text}</body></html>`,
    });
    expect(() => source("")).toThrow(/article body was empty/);
    const story = "<p>" + "The first boats will arrive at the islands tomorrow. ".repeat(8) + "</p>";
    const full = source(story);
    expect(full.textContent).toContain("first boats");
    expect(full.textContent).not.toContain("cookies");
  });

  it("finds the short entry beside a tag sidebar and keeps substantive side material", () => {
    const menu = '<div class="recent-posts"><h2>Recent posts</h2><ul>' +
      '<li><a href="/past">Other news from the port authority</a> - June 1</li>'.repeat(6) + '</ul></div>';
    const note = "The crew replaced the diesel with a quieter motor after successfully completing the winter trial. " +
      "We will post the technical report in the morning.";
    const source = (extra: string) => extractReadableSnapshot({
      baseUrl: "https://example.org/",
      documentHtml: `<html><body><div id="primary"><div><p>${note}</p></div>${menu}</div>
        <div id="secondary"><a href="/a" rel="tag">ferries 102</a><a href="/b" rel="tag">motors 765</a>
        <p>Monthly digest of the latest shipping news. Sponsor our newsletter.</p>${extra}</div></body></html>`,
    });
    const result = source("");
    expect(result.textContent).toContain(note);
    expect(result.textContent).not.toMatch(/ferries 102|Other news|Monthly digest/);
    expect(source("<p>" + "This is another chapter in the technical report. ".repeat(10) + "</p>").textContent)
      .toContain("another chapter");
  });

  it("identifies a clipped summary beside a feed, but never cuts a later conclusion", () => {
    const summary = "港を出たフェリーは東側の航路を通って島に向かいます。".repeat(3) + "船は…";
    const feed = "<ul>" + '<li><a href="/other"><p>Other stories from the harbor</p><time>16:00</time></a></li>'.repeat(12) + "</ul>";
    const source = (extra: string) => extractReadableSnapshot({
      baseUrl: "https://example.org/",
      documentHtml: `<html><head><meta property="og:title" content="港のニュース | 港">
        <meta name="description" content="${summary}"></head><body><main>
        <div><h1>港のニュース</h1><p>${summary}</p></div>${feed}${extra}</main></body></html>`,
    });
    expect(source("")).toMatchObject({ preview: true, textContent: summary });
    const complete = source("<p>" + "This is the continuation of the report, after the list of links. ".repeat(8) + "</p>");
    expect(complete.textContent).toContain("continuation of the report");
    expect(complete.preview).toBe(false);
  });

  it("keeps only a matching expandable description and leaves unrelated hidden material alone", () => {
    const lead = "New engineering research suggests an alternative to the existing designs for the river bridges. ".repeat(3);
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/",
      documentHtml: `<html><head><meta name="description" content="${lead.slice(0, 152)}">
        <meta property="og:title" content="River bridges"></head><body><main>
        <div><h1>River bridges</h1>
          <div class="clamped"><div aria-hidden="true"><p>${lead}</p><p>Hidden widget</p></div><button aria-expanded="false">More</button></div>
        </div><nav>${'<a href="/">Home</a>'.repeat(6)}</nav></main></body></html>`,
    });
    expect(result.textContent).toContain(lead.trim());
    expect(result.textContent).not.toContain("Hidden widget");
  });

  it("retains a short report and its notes above a much longer navigation footer", () => {
    const body = "Sailings were canceled because of thick fog across the east channel. ".repeat(6);
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/report",
      documentHtml: `<html><body><article><h1>Ferry report</h1><section><p>${body}<sup><a href="#fn2">2</a></sup></p></section>
        <footer><div id="fn2"><p>The captain confirmed it.</p></div>
        <nav>${'<a href="/other">Other sections</a>'.repeat(20)}</nav><p>${"Join the mailing list today. ".repeat(25)}</p></footer>
        </article></body></html>`,
    });
    expect(result.contentHtml).toContain("thick fog");
    expect(result.contentHtml).toContain('data-keep-note="2"');
    expect(result.contentHtml).toContain("The captain confirmed it.");
    expect(result.contentHtml).not.toContain("Join the mailing list");
  });

  it("keeps ruby pronunciation markup for display without doubling words in prose", () => {
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/",
      documentHtml: '<html><body><article><h1>Harbor</h1><p>海と<ruby>港<rp>(</rp><rt>みなと</rt><rp>)</rp></ruby>。' +
        'The new trans&shy;port plan. ' + "A few more words for our short news item. ".repeat(10) +
        "</p></article></body></html>",
    });
    expect(result.contentHtml).toContain("<ruby>港<rp>(</rp><rt>みなと</rt><rp>)</rp></ruby>");
    expect(result.textContent).toContain("海と港。The new transport plan.");
  });

  it("still marks a preview when its prompt is separated only by paragraph and line breaks", () => {
    const result = extractReadableSnapshot({
      baseUrl: "https://example.org/story",
      documentHtml: "<html><body><article><h1>Harbor plans</h1><p>" +
        "The bridge project includes a larger landing for passenger ferries. ".repeat(7) +
        "</p><p>Subscribe to<br>continue reading.</p></article></body></html>",
    });
    expect(result.preview).toBe(true);
    expect(result.contentHtml).toContain("The bridge project");
  });

  it("scopes extraction to one substantial headline article", () => {
    const snapshot = extractReadableSnapshot({
      baseUrl: "https://www.espn.example/story",
      documentHtml: `
        <html>
          <head>
            <title>Roster cuts</title>
            <meta property="og:image" content="/cardinals-video-poster.jpg">
          </head>
          <body>
            <nav>
              <h2>Welcome Ryan!</h2>
              <ul>
                <li>Manage my Account</li>
                <li>Edition: US</li>
                <li>TV Provider</li>
                <li>Settings</li>
                <li>Newsletters</li>
              </ul>
            </nav>
            <section>
              <h2>Favorites</h2>
              <p>${"Arizona Cardinals NFL account navigation. ".repeat(30)}</p>
            </section>
            <article class="ad-300"><p>Advertisement</p></article>
            <aside><p>${"Related news headline and timestamp. ".repeat(30)}</p></aside>
            <article class="article">
              <h1>2026 NFL roster cuts</h1>
              <figure data-video="player"><span>Play video</span></figure>
              <div><img src="/author.jpg" alt="NFL Nation"></div>
              <p>${"The complete roster report begins with the actual article. ".repeat(24)}</p>
              <p>${"Every team update remains part of the readable story. ".repeat(24)}</p>
            </article>
          </body>
        </html>
      `,
    });

    expect(snapshot.contentHtml).toContain("2026 NFL roster cuts");
    expect(snapshot.contentHtml).toContain("Every team update");
    expect(snapshot.imageUrl).toBe("https://www.espn.example/cardinals-video-poster.jpg");
    expect(snapshot.contentHtml).not.toContain("Welcome Ryan");
    expect(snapshot.contentHtml).not.toContain("Arizona Cardinals");
    expect(snapshot.contentHtml).not.toContain("Related news headline");
  });

  it("does not select a short headline card padded with layout whitespace over the story", () => {
    const { document } = parseHTML(`<html><body>
      <article><h2>The harbor</h2><p>${"The ferry service has expanded. ".repeat(40)}</p></article>
      <article><h1>Unrelated</h1>${" ".repeat(700)}<p>A short recommendation.</p></article>
    </body></html>`);
    expect(scopeDocumentToSingleArticle(document)).toBe(false);
    expect(document.body.textContent).toContain("The ferry service");
  });

  it("uses article JSON-LD as the standard lead-image fallback", () => {
    const snapshot = extractReadableSnapshot({
      baseUrl: "https://publisher.example/news/story",
      documentHtml: `
        <html>
          <head>
            <title>Structured article</title>
            <script type="application/ld+json">
              {
                "@context": "https://schema.org",
                "@graph": [{
                  "@type": "NewsArticle",
                  "image": { "url": "/images/structured-lead.jpg" }
                }]
              }
            </script>
          </head>
          <body><article>
            <h1>Structured article</h1>
            <p>${"A standards-based image fallback works without publisher selectors. ".repeat(20)}</p>
          </article></body>
        </html>
      `,
    });

    expect(snapshot.imageUrl).toBe("https://publisher.example/images/structured-lead.jpg");
  });

  it("falls through invalid Open Graph images to Twitter metadata", () => {
    const snapshot = extractReadableSnapshot({
      baseUrl: "https://publisher.example/story",
      documentHtml: `
        <html>
          <head>
            <title>Metadata fallback</title>
            <meta property="og:image" content="http://insecure.example/lead.jpg">
            <meta name="twitter:image" content="/images/twitter-lead.jpg">
          </head>
          <body><article>
            <h1>Metadata fallback</h1>
            <p>${"The extractor selects the first valid secure standard image. ".repeat(20)}</p>
          </article></body>
        </html>
      `,
    });

    expect(snapshot.imageUrl).toBe("https://publisher.example/images/twitter-lead.jpg");
  });

  it("keeps the full document when substantial headline articles are ambiguous", () => {
    const { document } = parseHTML(`
      <html><body>
        <article><h1>First story</h1><p>${"First article text. ".repeat(40)}</p></article>
        <article><h1>Second story</h1><p>${"Second article text. ".repeat(40)}</p></article>
      </body></html>
    `);

    expect(scopeDocumentToSingleArticle(document)).toBe(false);
    expect(document.body.textContent).toContain("First story");
    expect(document.body.textContent).toContain("Second story");
  });

  it("preserves sanitized HTTPS images without fetching or mirroring them", async () => {
    const store = testDatabase();
    const bookmark = {
      ...makeBookmark(),
      imageUrl: "https://cdn.example.com/stale-client-image.jpg",
    };
    store.insertBookmark(bookmark);

    const fetchedUrls: string[] = [];

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      fetchedUrls.push(url);

      if (url === bookmark.url) {
        return new Response(
          `
            <html>
              <head>
                <title>Politico Example</title>
                <meta name="author" content="Alec Hernandez" />
                <meta property="og:image" content="/lead.jpg" />
              </head>
              <body>
                <main>
                  <article>
                    <p>
                      Trump-endorsed Republican advances to runoff in Georgia special election for
                      MTG's seat. This paragraph is intentionally long enough to be considered
                      readable article content by Readability.
                    </p>
                    <p>
                      A second paragraph keeps the sample above the short-content threshold and
                      verifies that content is not lost during the image rewrite pass.
                    </p>
                    <img src="https://cdn.example.com/image.jpg" alt="Example image" />
                  </article>
                </main>
              </body>
            </html>
          `,
          {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
            },
          },
        );
      }

      return new Response("not found", { status: 404 });
    };

    const result = await runBookmarkExtraction({
      store,
      bookmark,
      fetchImpl,
    });

    expect(result.extractionStatus).toBe("complete");
    expect(result.contentHtml).toContain("Trump-endorsed Republican advances");
    expect(result.contentHtml).toContain('src="https://cdn.example.com/image.jpg"');
    expect(fetchedUrls).toEqual([bookmark.url]);
    expect(result.wordCount).toBeGreaterThan(20);
    expect(store.getBookmarkById(bookmark.userId, bookmark.id)?.imageUrl).toBe(
      "https://example.com/lead.jpg",
    );
  });

  it("returns an existing complete generation without fetching unless forced", async () => {
    const store = testDatabase();
    const bookmark = makeBookmark();
    store.insertBookmark(bookmark);
    const now = nowIso();
    store.putServerArticleContent(
      {
        id: "server-generation",
        bookmarkId: bookmark.id,
        userId: bookmark.userId,
        title: bookmark.title,
        contentHtml: `<p>${"existing complete article ".repeat(8)}</p>`,
        wordCount: 24,
        author: null,
        publishedDate: null,
        extractionStatus: "complete",
        failureCode: null,
        extractedAt: now,
        contentSource: "server",
        createdAt: now,
        updatedAt: now,
      },
      undefined,
      null,
    );
    let fetches = 0;

    const result = await runBookmarkExtraction({
      store,
      bookmark,
      fetchImpl: async () => {
        fetches += 1;
        return new Response("unexpected");
      },
    });

    expect(result.id).toBe("server-generation");
    expect(fetches).toBe(0);
  });

  it("uses one global budget of four manual fetches including HackMD fallback", async () => {
    const store = testDatabase();
    const bookmark = {
      ...makeBookmark(),
      url: "https://hackmd.io/@team/note",
      normalizedUrl: "https://hackmd.io/@team/note",
    };
    store.insertBookmark(bookmark);
    const calls: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];

    const result = await runBookmarkExtraction({
      store,
      bookmark,
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        calls.push({ url, redirect: init?.redirect });
        if (url.endsWith(".md?no-meta")) return new Response("missing", { status: 404 });
        if (url === bookmark.url) {
          return new Response(null, { status: 302, headers: { Location: "/step-1" } });
        }
        if (url.endsWith("/step-1")) {
          return new Response(null, { status: 302, headers: { Location: "/step-2" } });
        }
        return new Response(
          `
          <html><head><title>Budgeted article</title></head><body><article>
            <p>${"A readable paragraph stays within the bounded extraction fetch budget. ".repeat(12)}</p>
          </article></body></html>
        `,
          { headers: { "Content-Type": "text/html" } },
        );
      },
    });

    expect(result.extractionStatus).toBe("complete");
    expect(calls).toHaveLength(4);
    expect(calls.every((call) => call.redirect === "manual")).toBe(true);
  });

  it("refuses to follow more than two redirects", async () => {
    const store = testDatabase();
    const bookmark = makeBookmark();
    store.insertBookmark(bookmark);
    const calls: string[] = [];

    const result = await runBookmarkExtraction({
      store,
      bookmark,
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        calls.push(url);
        expect(init?.redirect).toBe("manual");
        return new Response(null, {
          status: 302,
          headers: { Location: `/redirect-${calls.length}` },
        });
      },
    });

    expect(calls).toHaveLength(3);
    expect(result.extractionStatus).toBe("failed");
    expect(result.failureCode).toBe("fetch_error");
  });

  it("refuses a bot check served in place of the page", async () => {
    const store = testDatabase();
    const bookmark = makeBookmark();
    store.insertBookmark(bookmark);
    const gate = `<!doctype html><html lang="en"><head><title>Checking your browser</title></head><body>
      <noscript><p>Turn on scripts to continue to this site.</p></noscript>
      <div role="alert"><p>We could not confirm you are a person. Check your connection, turn off
      blockers that stop scripts from loading, or come back in a few minutes and try once more.</p></div>
      <script src="/challenge.js"></script></body></html>`;

    const result = await runBookmarkExtraction({
      store,
      bookmark,
      fetchImpl: async () => new Response(gate, { headers: { "Content-Type": "text/html" } }),
    });

    expect(result.extractionStatus).toBe("failed");
    expect(result.failureCode).toBe("access_denied");
  });

  it("keeps short pages that show any mark of a published page or run no script", () => {
    const words =
      "The ferry to the outer islands now leaves at seven, an hour earlier than last summer, " +
      "and the last boat back sails at six. Bring cash for the pier cafe.";
    const page = (head: string, body: string) =>
      `<html><head><title>Ferry times</title>${head}</head><body>${body}</body></html>`;
    const pages = [
      page("", `<h1>Ferry times</h1><p>${words}</p><script src="/a.js"></script>`),
      page('<meta name="description" content="Ferry times">', `<p>${words}</p><script src="/a.js"></script>`),
      page("", `<div><p>${words}</p></div>`),
    ];
    for (const documentHtml of pages) {
      expect(extractReadableSnapshot({ documentHtml, baseUrl: "https://example.com/ferry" }).textContent).toContain(
        "outer islands",
      );
    }
  });

  it("preserves complete content when a forced server recapture fails", async () => {
    const store = testDatabase();
    const bookmark = makeBookmark();
    store.insertBookmark(bookmark);
    const now = nowIso();
    store.putClientArticleContent(
      {
        id: "client-generation",
        bookmarkId: bookmark.id,
        userId: bookmark.userId,
        title: bookmark.title,
        contentHtml: `<p>${"private captured article ".repeat(8)}</p>`,
        wordCount: 24,
        author: null,
        publishedDate: null,
        extractionStatus: "complete",
        failureCode: null,
        extractedAt: now,
        contentSource: "client",
        createdAt: now,
        updatedAt: now,
      },
      undefined,
      null,
    );

    const result = await runBookmarkExtraction({
      store,
      bookmark,
      force: true,
      fetchImpl: async () => new Response("blocked", { status: 403 }),
    });

    expect(result.id).toBe("client-generation");
    expect(result.extractionStatus).toBe("complete");
    expect(result.contentSource).toBe("client");
  });

  it("renders HackMD markdown as HTML instead of saving raw markdown markup", async () => {
    const store = testDatabase();
    const bookmark = {
      ...makeBookmark(),
      url: "https://hackmd.io/@murderteeth/S1A4kz-9bg",
      normalizedUrl: "https://hackmd.io/@murderteeth/S1A4kz-9bg",
      title: "hackmd.io",
    };
    store.insertBookmark(bookmark);

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url === "https://hackmd.io/@murderteeth/S1A4kz-9bg.md?no-meta") {
        return new Response(
          `
# Uptime Kuma x Yearn User Guide
we recently setup an [uptime kuma](https://github.com/louislam/uptime-kuma) server for monitoring the services, infra, and bots yearn depends on.

### monitors
- http
- push

this second paragraph makes the sample comfortably longer than the readability threshold so the rendered html is preserved.
          `.trim(),
          {
            headers: {
              "Content-Type": "text/markdown; charset=utf-8",
            },
          },
        );
      }

      return new Response("not found", { status: 404 });
    };

    const result = await runBookmarkExtraction({
      store,
      bookmark,
      fetchImpl,
    });

    expect(result.extractionStatus).toBe("complete");
    expect(result.contentHtml).toContain("<h1>Uptime Kuma x Yearn User Guide</h1>");
    expect(result.contentHtml).toContain(
      '<a href="https://github.com/louislam/uptime-kuma" target="_blank" rel="noopener noreferrer">uptime kuma</a>',
    );
    expect(result.contentHtml).not.toContain("[uptime kuma](");
    expect(result.wordCount).toBeGreaterThan(20);

    const updatedBookmark = store.getBookmarkById(bookmark.userId, bookmark.id);
    expect(updatedBookmark?.title).toBe("Uptime Kuma x Yearn User Guide");
    expect(updatedBookmark?.titleSource).toBe("fallback");
    expect(updatedBookmark?.siteName).toBe("HackMD");
  });

  it("normalizes malformed html roots before running readability", async () => {
    const store = testDatabase();
    const bookmark = {
      ...makeBookmark(),
      url: "https://vitalik.eth.limo/general/2026/04/02/secure_llms.html",
      normalizedUrl: "https://vitalik.eth.limo/general/2026/04/02/secure_llms.html",
    };
    store.insertBookmark(bookmark);

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url === bookmark.url) {
        return new Response(
          `
            <!DOCTYPE html>
            <html>
              <head>
                <title>Secure LLM Setup</title>
              </head>
              <body></body>
              <div id="doc" class="markdown-body">
                <article>
                  <h1>Secure LLM Setup</h1>
                  <p>
                    This first paragraph is intentionally long enough to look like article text
                    instead of chrome or navigation. It should survive malformed html roots and
                    still be extracted cleanly by the server reader.
                  </p>
                  <p>
                    A second paragraph keeps the sample above the readability threshold and proves
                    we recover content even when the parser places the article outside body.
                  </p>
                </article>
              </div>
            </html>
          `,
          {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
            },
          },
        );
      }

      return new Response("not found", { status: 404 });
    };

    const result = await runBookmarkExtraction({
      store,
      bookmark,
      fetchImpl,
    });

    expect(result.extractionStatus).toBe("complete");
    expect(result.failureCode).toBeNull();
    expect(result.contentHtml).toContain("This first paragraph is intentionally long enough");
    expect(result.wordCount).toBeGreaterThan(20);

    const updatedBookmark = store.getBookmarkById(bookmark.userId, bookmark.id);
    expect(updatedBookmark?.title).toBe("Secure LLM Setup");
    expect(updatedBookmark?.titleSource).toBe("fallback");
  });
});

it("flags an explicit access check before cleaning it out of the reader and narration", () => {
  const notice = "You have a preview view of this article while we are checking your access. When we have confirmed access, the full article content will load.";
  const story = "The harbor ferry is returning this week. ".repeat(55);
  const snapshot = extractReadableSnapshot({
    documentHtml: "<html><body><article><h1>Ferry returns</h1><p>" + notice + "</p><p>" + story +
      "</p><p>· 8:57 min</p></article></body></html>",
    baseUrl: "https://news.example/ferry",
  });
  expect(snapshot.preview).toBe(true);
  expect(snapshot.contentHtml).not.toMatch(/checking your access|8:57/);
  expect(snapshot.textContent).toContain("harbor ferry");
  const complete = extractReadableSnapshot({
    documentHtml: "<html><body><article><p>" + story + "</p><blockquote><p>" + notice + "</p></blockquote></article></body></html>",
    baseUrl: "https://news.example/ferry",
  });
  expect(complete.preview).toBe(false);
  expect(complete.contentHtml).toContain("checking your access");
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { separateSavedNotes } from "@url-keep/shared";
import { extractReadableSnapshot } from "./extraction";
import { readingText } from "./footnotes";
import { deriveNarrationText } from "./narration-text";

const href = "https://review.example/essay#fn-example";
const note = '<p>Full credit to <a href="/paper">the original paper</a>.</p>';
const popup = `<sup><a href="${href}">1</a><span>${note}</span></sup>`;
const speak = (contentHtml: string) => deriveNarrationText({ title: "", contentHtml }).text;
const paragraph = "The comparison holds across all the seasons. A long study of this curious place revealed another unusual effect in winter.";

function extract(html: string) {
  return extractReadableSnapshot({
    baseUrl: "https://review.example/essay",
    documentHtml: `<html><head><title>Seasonal change</title></head><body><article>
      <p>${paragraph}</p><p>${paragraph}</p>${html}<p>${paragraph}</p></article></body></html>`,
  });
}

describe("article notes", () => {
  it("keeps the complete sentence, classifies a popup before cleanup and preserves its link", () => {
    const live = popup.replace("<span>", '<span class="footnote-pop">');
    const snapshot = extract(`<p>The authors${live} agree.</p><p>Others${live} concur.</p>`);
    expect(snapshot.contentHtml.match(/data-keep-ref="1"/g)).toHaveLength(2);
    expect(snapshot.contentHtml.match(/data-keep-note="1"/g)).toHaveLength(1);
    expect(snapshot.contentHtml).toContain('href="https://review.example/paper"');
    expect(snapshot.textContent).toContain("The authors agree.");
    expect(snapshot.textContent).not.toContain("Full credit");
    expect(speak(snapshot.contentHtml)).toContain("The authors agree.\nOthers concur.");
    expect(speak(snapshot.contentHtml)).not.toContain("original paper");
  });

  it("recognizes numbered endnotes with backlinks and keeps unrelated superscripts", () => {
    const snapshot = extract(`<p>This author<a role="doc-noteref" href="#special">[3]</a> uses x<sup>2</sup>.</p>
      <section role="doc-endnotes"><h2>Notes</h2><ol><li id="special">
      First edition. <a role="doc-backlink" href="#up">Return</a></li></ol></section>`);
    expect(snapshot.contentHtml).toContain('data-keep-ref="3"');
    expect(snapshot.contentHtml).toContain('data-keep-note="3"');
    expect(snapshot.contentHtml).toContain("First edition.");
    expect(snapshot.contentHtml).not.toContain("Return");
    expect(snapshot.contentHtml).toContain("x<sup>2</sup>");
    expect(speak(snapshot.contentHtml)).toContain("This author uses x2.");
    expect(speak(snapshot.contentHtml)).not.toContain("First edition");
  });

  it("uses the full endnote when the page also includes a popup preview", () => {
    const snap = extract(`<p>Finding<sup><a href="#fn-5">5</a><span role="tooltip">Short version</span></sup>.</p>
      <section class="footnotes"><ol><li id="fn-5">${note}</li></ol></section>`);
    expect(snap.contentHtml.match(/Full credit/g)).toHaveLength(1);
    expect(snap.contentHtml).not.toContain("Short version");
    expect(speak(snap.contentHtml)).not.toContain("Full credit");
  });

  it("keeps traditional endnotes in the archive but out of word counts and narration", () => {
    const html = readFileSync(new URL("./fixtures/articles/newsletter-footnotes.html", import.meta.url), "utf8");
    const snap = extractReadableSnapshot({ baseUrl: "https://example.org/news", documentHtml: html });
    expect(snap.contentHtml).toContain("harmonic constants");
    expect(snap.textContent).not.toContain("harmonic constants");
    expect(speak(snap.contentHtml)).not.toContain("harmonic constants");
    expect(snap.wordCount).toBe(snap.textContent.trim().split(/\s+/).length);
  });

  it("repairs old saved popups without splitting paragraphs or repeating notes", () => {
    const html = `<p>The authors${popup} agree${popup}.</p>`;
    expect(readingText(html).trim()).toBe("The authors agree.");
    expect(speak(html)).toBe("The authors agree.");
    const fixed = separateSavedNotes(html);
    expect(fixed.match(/Full credit/g)).toHaveLength(1);
    expect(separateSavedNotes(fixed)).toBe(fixed);
  });

  it("leaves ambiguous references and ordinary superscripts alone", () => {
    const normal = '<p>Link<sup><a href="/other#fn1">1</a></sup> and x<sup>2</sup>.</p>';
    const result = extract(normal + '<p id="fn1">Unrelated text.</p>');
    expect(result.contentHtml).toContain("Unrelated text.");
    expect(result.contentHtml).not.toContain("data-keep");
    expect(speak(normal)).toBe("Link1 and x2.");
  });

  it("does not spell URLs or suppress ordinary link labels in speech", () => {
    expect(speak('<p>Read <a href="https://books.example/a">my report</a> at https://example.com/a/b?q=3.</p>' +
      '<p>See <a href="https://example.org">https://example.org</a> for details.</p><p>https://example.org/guide</p>'))
      .toBe("Read my report.\nSee for details.");
  });
});

describe("supplementary reading", () => {
  const explanation = "Survey crews measured the depth at the same tide each day, so the figures can be compared across seasons.";
  const correction = "An earlier version reported the wrong tide. The crew made the second reading at low tide.";
  const upgrade = "Our premium plan includes daily briefings and access to every edition at a low introductory price.";
  const share = "Send this story by email or post it to one of your favorite social networks.";

  it.each([
    ["how the depth was measured", explanation, ""],
    ["a correction", correction, ""],
    ["membership options", upgrade, "<button>Choose a plan</button>"],
    ["share this story", share, "<button>Send</button>"],
    ["", upgrade, "<button>Choose a plan</button>"],
    ["", correction, ""],
  ])("only attaches text linked from the article (%s, %s)", (label, body, control) => {
    const sentence = label ? `See <a href="#panel">${label}</a> for details.` : "See the public record for details.";
    const snap = extract(`<p>${sentence}</p><aside id="panel"><p>${body}</p>${control}</aside>`);
    const attached = !!label && !control;
    expect(snap.contentHtml.includes('data-keep-note="s1"')).toBe(attached);
    if (attached) expect(snap.contentHtml).toContain(body);
    if (control) expect(snap.contentHtml).not.toContain(body);
    // Don't guess where an unlinked correction belongs or invent a reference.
    expect(snap.textContent).toContain(label || "the public record");
    expect(speak(snap.contentHtml)).toContain(label || "the public record");
    if (attached) {
      expect(snap.textContent).not.toContain(body);
      expect(speak(snap.contentHtml)).not.toContain(body);
    }
  });

  it("retains citations inside a linked aside once, even with multiple references", () => {
    const ref = '<a href="#season">the season</a>';
    const snap = extract(`<p>Consult ${ref} and check ${ref}.</p>
      <aside id="season"><p>${explanation}<sup><a href="#fn-7">7</a></sup></p></aside>
      <ol class="footnotes"><li id="fn-7">${note}</li></ol>`);
    expect(snap.contentHtml.match(/data-keep-ref="s1"/g)).toHaveLength(2);
    expect(snap.contentHtml.match(/data-keep-note="s1"/g)).toHaveLength(1);
    expect(snap.contentHtml).toContain('data-keep-note="7"');
    expect(snap.contentHtml).toContain("the original paper");
    expect(snap.textContent).not.toContain(explanation);
    expect(speak(snap.contentHtml)).toContain("Consult the season and check the season.");
    expect(speak(snap.contentHtml)).not.toContain("original paper");
  });

  it("leaves other pages, duplicate targets and navigation alone", () => {
    const snap = extract(`<p>See <a href="/other#local">other</a>, <a href="#dupe">this</a> <a href="#nav">links</a> and <a href="#widget">a widget</a>.</p>
      <aside id="local"><p>${explanation}</p></aside>
      <aside id="dupe"><p>${correction}</p></aside><p id="dupe">Ambiguous.</p>
      <aside id="widget" data-keep-controls><p>${upgrade}</p></aside>
      <aside id="nav"><p><a href="/index">Latest stories</a></p></aside>`);
    expect(snap.contentHtml).not.toContain("data-keep");
    expect(snap.contentHtml).toContain('href="https://review.example/other#local"');
  });

  it("never promotes a preview or appends supplemental content to it", () => {
    const snap = extract(`<p>See <a href="#panel">the method</a>.</p>
      <aside id="panel"><p>${explanation.repeat(60)}</p></aside><p>Subscribe to continue reading.</p>`);
    expect(snap.preview).toBe(true);
    expect(snap.contentHtml).not.toContain(explanation);
    expect(snap.contentHtml).not.toContain("data-keep-note");
  });
});

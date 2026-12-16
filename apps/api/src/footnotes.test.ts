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

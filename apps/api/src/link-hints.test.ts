import { expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { preparePage } from "./article-cleanup";
import { extractReadableSnapshot } from "./extraction";
import { deriveNarrationText } from "./narration-text";

it("uses link structure across languages and protects other screen-reader labels", () => {
  const { document } = parseHTML(
    "<html><body><p>" +
      '<a href="/a" target="_blank">Fahrplan<span class="sr-only">Öffnet in neuem Fenster</span></a>' +
      '<a href="/b" target="_blank"><span class="sr-only">Download schedule</span></a>' +
      '<a href="/c">Read more<span class="sr-only"> about ferries</span></a>' +
      '<a href="/d" target="_blank">Budget<span class="sr-only"> (revised)</span></a>' +
      '<a href="/e" target="_blank">Download<span class="sr-only"> 2026 report</span></a>' +
      '<span class="visually-hidden">Notes</span></p></body></html>',
  );
  preparePage(document);
  expect([...document.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
    "Fahrplan",
    "Download schedule",
    "Read more about ferries",
    "Budget (revised)",
    "Download 2026 report",
  ]);
  expect(document.querySelector(".visually-hidden")?.textContent).toBe("Notes");
});

it("drops hidden link annotations before scoring or counting article text", () => {
  const page = (hints: boolean) =>
    extractReadableSnapshot({
      baseUrl: "https://harbor.example/story",
      documentHtml:
        "<html><head><title>Ferry service</title></head><body><article>" +
        '<p>Check the <a href="/schedule"><strong>summer schedule</strong>' +
        (hints ? '\u2060<span class="note sr-only">(opens in a new window)</span>' : "") +
        '</a>, including the <a href="/overnight">overnight route' +
        (hints ? '<span class="visually-hidden"> (s’ouvre dans un nouvel onglet)</span>' : "") +
        "</a>. The new service runs throughout the summer on weekends and holidays.</p>" +
        '<p>Use <a href="/api"><code>next_departure</code>' +
        (hints ? '<span class="screen-reader-text">Opens in a new tab</span>' : "") +
        "</a> to check the next departure. The tide sometimes affects the times.</p>" +
        "</article></body></html>",
    });
  const clean = page(true);
  expect(clean).toEqual(page(false));
  expect(clean.contentHtml).toContain('href="https://harbor.example/schedule"');
  expect(clean.contentHtml).toContain("<code>next_departure</code>");
  expect(
    deriveNarrationText({ title: "Ferry service", contentHtml: clean.contentHtml }).text,
  ).toContain("summer schedule, including the overnight route.");
});

it("removes hints from old copies without flattening link labels or changing prose", () => {
  const title = "Ferry service";
  const copy = (suffix: string) =>
    '<p>See <a href="/docs"><span><code>mode</code></span>' +
    suffix +
    '</a>, then <a href="/notes">the notes [opens in new tab]</a>.</p>' +
    "<p>The label (opens in a new window) is optional.</p>" +
    '<p>Keep <a href="/only">(opens in a new tab)</a> and ' +
    '<a href="/code"><code>example (opens in a new window)</code></a>.</p>';
  const result = deriveNarrationText({
    title,
    contentHtml: copy("\u2060<span>(opens in a new window)</span>"),
  });
  expect(result).toEqual(deriveNarrationText({ title, contentHtml: copy("") }));
  expect(result.text).toBe(
    [
      "Ferry service.",
      "See mode, then the notes.",
      "The label (opens in a new window) is optional.",
      "Keep (opens in a new tab) and example (opens in a new window).",
    ].join("\n"),
  );
});

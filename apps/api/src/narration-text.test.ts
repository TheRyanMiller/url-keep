import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/narration-text.json";
import { deriveNarrationText, NARRATION_TEXT_MAX_CHARS, NarrationTextError } from "./narration-text";

describe("deriveNarrationText", () => {
  it("carries old reader repairs into new narration without voicing caption paragraphs or link hints", () => {
    const { text } = deriveNarrationText({
      title: "Harbor",
      author: "Ana Ruiz",
      contentHtml: `<p><span>March 2, 2024</span><span>Updated 08:00</span></p>
        <figure><figcaption><p>The pier.</p></figcaption></figure>
        <p>They re<em>opened</em> the pier.<br>See the <a href="/map">map<span>(opens in a new tab)</span></a>.</p>
        <p>The evening ferry now stops beneath the railway bridge before carrying on to the far shore.</p>
        <div><p>Ana Ruiz is the transportation reporter.</p></div>`,
    });
    expect(text).toBe("Harbor.\nMarch 2, 2024 · Updated 08:00.\nThey reopened the pier. See the map.\n" +
      "The evening ferry now stops beneath the railway bridge before carrying on to the far shore.");
  });

  for (const fixture of fixtures) {
    it(fixture.name, () => {
      expect(deriveNarrationText({
        title: fixture.title,
        contentHtml: fixture.html,
      })).toEqual({
        text: fixture.expected,
        sha256: fixture.sha256,
      });
    });
  }

  it("counts supplementary characters once and includes spoken punctuation in the limit", () => {
    const title = "𠮷" + "a".repeat(NARRATION_TEXT_MAX_CHARS - 2);
    expect(deriveNarrationText({ title, contentHtml: "" }).text).toBe(title + ".");
    expect(() => deriveNarrationText({ title: title + "b", contentHtml: "" }))
      .toThrowError(new NarrationTextError("text_too_large"));
  });

  it("rejects empty results", () => {
    expect(() => deriveNarrationText({ title: "", contentHtml: "<pre>ignored</pre>" }))
      .toThrowError(new NarrationTextError("empty_text"));
  });
});

it("speaks repeated speaker labels, responses and refrains in order", () => {
  const { text } = deriveNarrationText({
    title: "Interview",
    contentHtml: "<h1>Interview</h1><p>Robin</p><p>Ready?</p><p>Alex</p><p>Yes.</p>" +
      "<p>Robin</p><p>Still ready?</p><p>Alex</p><p>Yes.</p>",
  });
  expect(text.split("\n")).toEqual(["Interview.", "Robin.", "Ready?", "Alex.", "Yes.", "Robin.", "Still ready?", "Alex.", "Yes."]);
});

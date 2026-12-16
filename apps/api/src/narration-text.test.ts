import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/narration-text.json";
import { deriveNarrationText, NarrationTextError } from "./narration-text";

describe("deriveNarrationText", () => {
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

  it("rejects empty and oversized results", () => {
    expect(() => deriveNarrationText({ title: "", contentHtml: "<pre>ignored</pre>" }))
      .toThrowError(new NarrationTextError("empty_text"));
    expect(() => deriveNarrationText({ title: "x".repeat(100_001), contentHtml: "" }))
      .toThrowError(new NarrationTextError("text_too_large"));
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

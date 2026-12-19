import { hash } from "node:crypto";
import { blockText, removeFootnotes } from "./footnotes";
import { tidyReaderMarkup, webAddresses } from "@url-keep/shared";
import { parseHTML } from "linkedom";

// Count Unicode code points, as the speech service does.
export const NARRATION_TEXT_MAX_CHARS = 300_000;

const BLOCK_SELECTOR = "h1, h2, h3, h4, h5, h6, p, blockquote, li";
const TERMINAL_PUNCTUATION = /[.!?:;](?:["'\u2019\u201d)\]}]+)?$/u;
const CONTROL_CHARACTER = /[\p{Cc}\p{Cf}]/u;

export class NarrationTextError extends Error {
  constructor(readonly code: "empty_text" | "text_too_large") {
    super(code === "empty_text" ? "Article has no narratable text" : "Article is too long to narrate");
    this.name = "NarrationTextError";
  }
}

function normalizeText(value: string): string {
  let normalized = "";
  const wellFormed = Array.from(value, (character) => {
    const codePoint = character.codePointAt(0)!;
    return character.length === 1 && codePoint >= 0xd800 && codePoint <= 0xdfff ? "\ufffd" : character;
  }).join("");
  for (const character of wellFormed.normalize("NFC")) {
    normalized += CONTROL_CHARACTER.test(character) ? " " : character;
  }
  return normalized.replace(/\s+/gu, " ").trim();
}

function sentence(value: string): string {
  return TERMINAL_PUNCTUATION.test(value) ? value : `${value}.`;
}

export function deriveNarrationText(input: { title: string; author?: string | null; contentHtml: string }) {
  const { document } = parseHTML("<html><body></body></html>");
  const container = document.createElement("article");
  container.innerHTML = input.contentHtml;
  tidyReaderMarkup(container, input.author);
  removeFootnotes(container);
  return speech(input.title, container);
}

function withoutAddresses(value: string) {
  const addresses = webAddresses(value);
  if (!addresses.length) return value;
  let result = "", from = 0;
  for (const { start, address } of addresses) {
    const before = value.slice(from, start);
    result += /^[.!?]?(?:\s*$)/.test(value.slice(start + address.length))
      ? before.replace(/\s+at\s+$/i, " ")
      : before;
    from = start + address.length;
  }
  return (result + value.slice(from)).replace(/\s+([.,;:!?])/g, "$1")
    .replace(/\(\s*\)|\[\s*\]/g, "").replace(/^[\s.,;:!?]+$/, "");
}

function speech(rawTitle: string, container: Element) {
  const prose = (value: string) => normalizeText(withoutAddresses(value));
  const title = prose(rawTitle);
  const blocks: string[] = [];
  if (title) blocks.push(sentence(title));

  for (const element of container.querySelectorAll(BLOCK_SELECTOR)) {
    if (element.closest("code, pre, table, figcaption")) continue;
    if (element.querySelector(BLOCK_SELECTOR)) continue;
    const text = prose(blockText(element));
    if (!text || (blocks.length === 1 && text === title && /^H[1-6]$/.test(element.tagName))) continue;
    blocks.push(sentence(text));
  }

  const text = blocks.join("\n");
  if (!text) {
    throw new NarrationTextError("empty_text");
  }
  if (text.length > NARRATION_TEXT_MAX_CHARS) {
    let count = 0;
    for (const _ of text) {
      if (++count > NARRATION_TEXT_MAX_CHARS) throw new NarrationTextError("text_too_large");
    }
  }

  return {
    text,
    sha256: hash("sha256", text),
  };
}

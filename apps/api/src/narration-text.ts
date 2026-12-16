import { hash } from "node:crypto";
import { removeFootnotes, readingText } from "./footnotes";
import { removeLinkHint, separateSavedNotes, webAddresses } from "@url-keep/shared";
import { parseHTML } from "linkedom";
import type { Database } from "./database";

export const NARRATION_TEXT_MAX_CHARS = 100_000;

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

type Source = { title: string; contentHtml: string };

function article(input: Source) {
  const { document } = parseHTML("<html><body></body></html>");
  const container = document.createElement("article");
  container.innerHTML = input.contentHtml;
  return container;
}

export function deriveNarrationText(input: Source) {
  const container = article({ ...input, contentHtml: separateSavedNotes(input.contentHtml) });
  removeFootnotes(container);
  for (const link of container.querySelectorAll("a[href]")) removeLinkHint(link);
  return speech(input.title, container, "reader");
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

function speech(rawTitle: string, container: Element, mode: "legacy" | "reader" = "legacy") {
  const prose = (value: string) => normalizeText(mode === "reader" ? withoutAddresses(value) : value);
  const title = prose(rawTitle);
  const blocks: string[] = [];
  // Old migrations must still reproduce old recording hashes. New speech keeps
  // repeated speaker names, answers and refrains, skipping only an opening title.
  const seen = mode === "legacy" ? new Set([title]) : null;
  if (title) blocks.push(sentence(title));

  for (const element of container.querySelectorAll(BLOCK_SELECTOR)) {
    if (element.closest("code, pre, table")) continue;
    if (element.querySelector(BLOCK_SELECTOR)) continue;
    const text = prose(element.textContent ?? "");
    if (!text || seen?.has(text) || (blocks.length === 1 && text === title && /^H[1-6]$/.test(element.tagName))) continue;
    seen?.add(text);
    blocks.push(sentence(text));
  }

  const text = blocks.join("\n");
  if (!text) {
    throw new NarrationTextError("empty_text");
  }
  if ([...text].length > NARRATION_TEXT_MAX_CHARS) {
    throw new NarrationTextError("text_too_large");
  }

  return {
    text,
    sha256: hash("sha256", text),
  };
}

// Only retire a recording if it actually spoke a hint. Leave the immutable
// article, public links and reading positions alone. Never submit a job here.
export function migrateNarrationHints(db: Database) {
  const candidates = db.all<{ id: string }>(`
    SELECT n.id FROM narrations n JOIN article_content a ON a.id = n.article_id
    WHERE n.status IN ('ready', 'pending') AND a.content_html LIKE '%open%'
  `);
  // Read one body at a time, even when upgrading a large offline library.
  for (const { id } of candidates) {
    const row = db.get<Source & { text_sha256: string }>(
      `SELECT a.title, a.content_html AS contentHtml, n.text_sha256
       FROM narrations n JOIN article_content a ON a.id = n.article_id WHERE n.id = ?`,
      id,
    )!;
    const container = article(row);
    try {
      if (speech(row.title, container).sha256 !== row.text_sha256) continue;
      for (const link of container.querySelectorAll("a[href]")) removeLinkHint(link);
      if (speech(row.title, container).sha256 !== row.text_sha256) {
        db.run("UPDATE narrations SET stale = 1 WHERE id = ?", id);
      }
    } catch (error) {
      if (!(error instanceof NarrationTextError)) throw error;
    }
  }
  db.run(`UPDATE offline_sync_state SET revision = revision + 1 WHERE user_id IN (
    SELECT a.user_id FROM narrations n JOIN article_content a ON a.id = n.article_id
    WHERE n.stale = 1 AND n.status = 'ready'
  )`);
}

// Upgrade metadata only. Cached bodies, share URLs and reading positions are
// keyed by immutable article IDs. Rebuild affected audio only on the next request.
export function migrateCitationMetadata(db: Database) {
  const candidates = db.all<{ id: string }>(`
    SELECT id FROM article_content WHERE content_html LIKE '%<sup>%<span>%'
  `);
  for (const { id } of candidates) {
    const row = db.get<Source & { text_sha256: string | null; word_count: number }>(
      `SELECT a.title, a.content_html AS contentHtml, a.word_count, n.text_sha256
       FROM article_content a LEFT JOIN narrations n ON n.article_id = a.id AND n.stale = 0
         AND n.status IN ('pending', 'ready')
       WHERE a.id = ? AND a.content_html IS NOT NULL`, id);
    if (!row) continue;
    const repaired = separateSavedNotes(row.contentHtml);
    if (repaired === row.contentHtml) continue;
    const words = readingText(repaired).match(/\S+/g)?.length ?? 0;
    if (words !== row.word_count) {
      // A word-count change normally revokes a share. This upgrade runs in
      // one transaction and leaves the published article byte-for-byte intact.
      const share = db.get<{
        id: string; share_id: string; share_enabled_at: string | null; share_revoked_at: string | null;
      }>(`SELECT id, share_id, share_enabled_at, share_revoked_at FROM bookmarks
          WHERE id = (SELECT bookmark_id FROM article_content WHERE id = ?) AND share_id IS NOT NULL`, id);
      db.run("UPDATE article_content SET word_count = ? WHERE id = ?", words, id);
      if (share) db.run(
        "UPDATE bookmarks SET share_id = ?, share_enabled_at = ?, share_revoked_at = ? WHERE id = ?",
        share.share_id, share.share_enabled_at, share.share_revoked_at, share.id,
      );
    }
    if (!row.text_sha256) continue;
    try {
      const old = article(row);
      for (const link of old.querySelectorAll("a[href]")) removeLinkHint(link);
      if (speech(row.title, old).sha256 !== row.text_sha256 ||
          deriveNarrationText(row).sha256 === row.text_sha256) continue;
      db.run("UPDATE narrations SET stale = 1 WHERE article_id = ?", id);
      db.run("UPDATE offline_sync_state SET revision = revision + 1 WHERE user_id IN (SELECT user_id FROM article_content WHERE id = ?)", id);
    } catch (error) {
      if (!(error instanceof NarrationTextError)) throw error;
    }
  }
}

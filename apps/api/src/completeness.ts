import { hasAccessNotice } from "@url-keep/shared";

// Decides whether a captured copy may be only the part a paywall or sign-up wall shows.
// A possible preview stays readable and shareable; the apps label it, and it never quietly
// replaces a fuller copy. Prefer the publisher's schema.org markers. The prompts below are
// generic wording only, and the same rule applies as in article-cleanup.ts: nothing for a
// single site.

export type AccessMarkers = {
  checking?: boolean;
  // From the publisher's own article metadata, when it says so.
  accessibleForFree: boolean | null;
  declaredWords: number | null;
};

// Prompts that only appear where the text stops early. Each names the wall itself: an
// ordinary sentence about reading on, or a pointer to the full story elsewhere, does not count.
const CUT_OFF_PROMPTS = [
  /\b(?:subscribe|sign in|sign up|log in|register|join|create an? (?:free )?account)\b[^.!?\n]{0,60}\b(?:continue|keep) reading\b/i,
  /\b(?:this|the) (?:article|story|post|content) is (?:only )?(?:available )?(?:exclusively )?(?:for|to) (?:paid |paying )?(?:subscribers|members)\b/i,
  /\byou(?:'ve| have) (?:reached|used|read) (?:your|all of your|all your)(?: \w+){0,3} (?:limit|free (?:articles|stories))\b/i,
  /\bunlock (?:this|the full) (?:article|story)\b/i,
  /\bkeep reading with (?:a|an|your)\b/i,
  /\bfor (?:paid )?subscribers only\b/i,
];
// Complete pages carry this line too, so it only counts beside another sign.
const SIGN_IN_FOOTER = /\balready (?:a subscriber|a member|have an account)\?/i;

const LONG_COPY_WORDS = 1000;
const TAIL_CHARS = 500;

function booleanValue(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && /^(true|false)$/i.test(value.trim()))
    return value.trim().toLowerCase() === "true";
  return null;
}

function countValue(value: unknown): number | null {
  const number = typeof value === "string" ? Number(value.replace(/[,\s]/g, "")) : value;
  return typeof number === "number" && Number.isInteger(number) && number > 0 ? number : null;
}

function isArticle(value: Record<string, unknown>) {
  const types = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
  return types.some(
    (type) =>
      typeof type === "string" &&
      (type === "BlogPosting" || type === "Report" || type.endsWith("Article")),
  );
}

function visit(value: unknown, markers: AccessMarkers) {
  if (Array.isArray(value)) {
    for (const item of value) visit(item, markers);
    return;
  }
  if (!value || typeof value !== "object") return;
  const object = value as Record<string, unknown>;
  if (isArticle(object)) {
    markers.accessibleForFree ??= booleanValue(object.isAccessibleForFree);
    markers.declaredWords ??= countValue(object.wordCount);
  }
  visit(object["@graph"], markers);
}

export function readAccessMarkers(document: Document): AccessMarkers {
  const markers: AccessMarkers = { accessibleForFree: null, declaredWords: null };
  // Readability can fold the heading into the first line or discard the check.
  // Look for the visible status in the opening blocks before it runs.
  const article = document.querySelector("article") ?? document.querySelector("main") ?? document.body;
  if (article && [...article.querySelectorAll("p, [role=status], [aria-live]")].slice(0, 10).some(
    (block) => !block.closest("blockquote, pre, code, [hidden], [aria-hidden=true]") &&
      hasAccessNotice((block.textContent ?? "").slice(0, 400)),
  )) markers.checking = true;
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      visit(JSON.parse(script.textContent ?? ""), markers);
    } catch {
      // Ignore malformed publisher metadata.
    }
  }
  return markers;
}

export function endsWithCutOffPrompt(text: string) {
  const tail = text.slice(-TAIL_CHARS);
  return CUT_OFF_PROMPTS.some((prompt) => prompt.test(tail));
}

export function isPreviewCopy(input: { text: string; words: number; markers: AccessMarkers }) {
  const { text, words, markers } = input;
  if (markers.checking || hasAccessNotice(text.slice(0, 400))) return true;
  const paid = markers.accessibleForFree === false;
  // A long copy that ends with a sign-up box is a full article with a promotion.
  const ending = words < LONG_COPY_WORDS ? text.slice(-TAIL_CHARS) : "";
  if (endsWithCutOffPrompt(ending)) return true;
  // A paid article this short is the teaser, not the story. Teasers run 30 to 100 words.
  if (paid && words < 100) return true;
  // None of these proves a cut on its own: publishers miscount words, mark whole sites as
  // paid, and print a sign-in line under complete pages. Two of them together do.
  const signs = [
    paid,
    markers.declaredWords !== null && words < markers.declaredWords * 0.6,
    SIGN_IN_FOOTER.test(ending),
  ];
  return signs.filter(Boolean).length >= 2;
}

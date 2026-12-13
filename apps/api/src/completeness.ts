// Decides whether a captured copy is only the part a paywall or sign-up wall shows.
// A preview stays readable, but apps label it and it cannot become a public link.
// Prefer the publisher's schema.org markers. The prompts below are generic wording only, and
// the same rule applies as in article-cleanup.ts: nothing for a single site.

export type AccessMarkers = {
  // From the publisher's own article metadata, when it says so.
  accessibleForFree: boolean | null;
  declaredWords: number | null;
};

// Prompts that only appear where the text stops early.
const CUT_OFF_PROMPTS = [
  /\b(?:to|and) (?:continue|keep) reading\b/i,
  /\b(?:subscribe|sign in|sign up|log in|register|join)\b[^.!?\n]{0,60}\b(?:continue|keep) reading\b/i,
  /\bcontinue reading (?:this|the full|the) (?:article|story|post)\b/i,
  /\b(?:read|see) the (?:full|rest of the|entire|whole) (?:article|story|post)\b/i,
  /\bthe rest of (?:this|the) (?:article|story|post)\b/i,
  /\b(?:this|the) (?:article|story|post|content) is (?:only )?(?:available )?(?:exclusively )?(?:for|to) (?:paid |paying )?(?:subscribers|members)\b/i,
  /\byou(?:'ve| have) (?:reached|used|read) (?:your|all of your|all your)(?: \w+){0,3} (?:limit|free (?:articles|stories))\b/i,
  /\balready (?:a subscriber|a member|have an account)\?/i,
  /\bunlock (?:this|the full) (?:article|story)\b/i,
  /\bkeep reading with (?:a|an|your)\b/i,
  /\bfor (?:paid )?subscribers only\b/i,
];

// Long copies that end with a sign-up box are full articles with a promotion.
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
  if (markers.declaredWords && words < markers.declaredWords * 0.6) return true;
  if (words < LONG_COPY_WORDS && endsWithCutOffPrompt(text)) return true;
  // A paid article this short is the teaser, not the story. Teasers run 30 to 100 words.
  return markers.accessibleForFree === false && words < 100;
}

import { z } from "zod";

const hosts = /^(?:(?:www|mobile|m)\.)?(?:x\.com|twitter\.com|fxtwitter\.com|fixupx\.com)$/;
const path =
  /^\/(?:([a-z0-9_]{1,15})\/(?:status|article)|i\/web\/status)\/([1-9]\d{0,19})(?:\/(photo|video)\/([1-9]\d?))?\/?$/i;

// Keep snowflakes as strings. The spelling of the handle can change over time.
export function xAddress(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !hosts.test(url.hostname)
  )
    return null;
  const match = path.exec(url.pathname);
  if (!match) return null;
  return {
    id: match[2],
    article: /\/article\//i.test(url.pathname),
    handle: match[1] && match[1].toLowerCase() !== "i" ? match[1] : null,
    media: match[4] ? Number(match[4]) : null,
  };
}

export function xTitle(value: string, handle?: string | null) {
  const text = value
    .trim()
    .replace(/\s*\|\s*[^|]{1,100} \(@[a-z0-9_]+\) on X$/i, "")
    .replace(/^[^\n]{1,120}? on (?:X|Twitter):\s*["“]?/i, "")
    .replace(/\s*(?:\/|\||[-–—])\s*(?:X|Twitter)\s*$/i, "")
    .replace(/["”]$/, "")
    .trim();
  if (!text || hosts.test(text) || /^https?:\/\/\S+$/i.test(text)) {
    return handle ? "Post by @" + handle : "Post on X";
  }
  const first = text.split(/\r?\n/)[0].trim();
  const headline = first.match(
    /^([A-Z0-9][A-Z0-9’'&-]*(?: +[A-Z0-9][A-Z0-9’'&-]*){2,12})(?= +[A-Z][a-z]{2,} +[a-z])/,
  );
  const sentence = headline?.[1] ?? first.split(/(?<=[.!?。！？])\s/u)[0];
  const chars = Array.from(sentence);
  if (chars.length <= 100) return sentence;
  return (
    chars
      .slice(0, 99)
      .join("")
      .replace(/\s+\S*$/, "")
      .trimEnd() + "…"
  );
}

const id = z.string().regex(/^[1-9]\d{0,19}$/);
const handle = z.string().regex(/^[a-zA-Z0-9_]{1,15}$/);
const imageUrl = z.string().regex(/^https:\/\/pbs\.twimg\.com\/[a-zA-Z0-9_./?&=%-]+$/);
const link = z
  .string()
  .url()
  .regex(/^https?:\/\//);
export const xSummarySchema = z.object({
  post_id: id,
  enabled: z.boolean(),
  status: z.enum(["link", "loading", "ready", "error", "unavailable", "quota"]),
  handle: handle.nullable(),
  name: z.string().nullable(),
  title: z.string(),
  article: z.boolean(),
  words: z.number().int().nonnegative(),
  group_id: z.string().uuid().nullable(),
  version: z.string().uuid().nullable(),
  count: z.number().int().nonnegative(),
  partial: z.boolean(),
  expires_at: z.number().nullable(),
});
export type XSummary = z.infer<typeof xSummarySchema>;

const part = z.object({
  text: z.string(),
  href: link.optional(),
  article: link.optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  strike: z.boolean().optional(),
  code: z.boolean().optional(),
});
const media = z.object({
  url: imageUrl,
  alt: z.string(),
  video: z.boolean(),
  width: z.number().positive(),
  height: z.number().positive(),
});
const block = z.object({
  kind: z.enum([
    "paragraph",
    "heading",
    "subheading",
    "list",
    "number",
    "quote",
    "divider",
    "media",
    "code",
    "embed",
  ]),
  parts: z.array(part),
  image: media.optional(),
  depth: z.number().int().min(0).max(5).optional(),
  number: z.number().int().positive().optional(),
});
export type XBlock = z.infer<typeof block>;
const content = z.object({
  id,
  handle,
  name: z.string(),
  author_id: id,
  avatar: imageUrl.optional(),
  published: z.string(),
  parts: z.array(part),
  media: z.array(media),
  sensitive: z.boolean(),
  preview: z.boolean(),
  headline: z.string().optional(),
  article_id: id.optional(),
  blocks: z.array(block).optional(),
  poll: z.array(z.object({ label: z.string(), votes: z.number().nonnegative() })).optional(),
  reposted_by: handle.optional(),
});
const post = content.extend({
  parent: id.nullable(),
  quote: content.optional(),
  quote_missing: z.boolean().optional(),
});
export const xThreadSchema = z.object({
  version: z.string().uuid(),
  checked_at: z.number(),
  posts: z.array(post).min(1).max(100),
  earlier: z.boolean(),
  later: z.boolean(),
  branches: z.array(id),
  images: z.record(imageUrl, z.string().regex(/^data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/=]+$/)),
});
export type XThread = z.infer<typeof xThreadSchema>;
export type XPost = z.infer<typeof post>;
export type XContent = z.infer<typeof content>;
export type XPart = z.infer<typeof part>;
export const xPreferenceSchema = z.object({ enabled: z.boolean() });

export function xPostUrl(post: Pick<XContent, "handle" | "id">) {
  return "https://x.com/" + post.handle + "/status/" + post.id;
}

export function xHasCopy(x?: XSummary, now = Date.now()) {
  return !!(x?.version && x.expires_at && x.expires_at > now);
}

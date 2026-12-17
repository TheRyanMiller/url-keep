import { articleBlocks } from "./article";
import { xAddress, type XContent, type XPart, type XPost } from "@url-keep/shared";

import { object, array, photo, string, snowflake, webLink, username, type ObjectMap } from "./value";

function attachments(p: ObjectMap) {
  const media = object(p.media);
  const result: XContent["media"] = [];
  const cover = object(object(object(p.article).cover_media).media_info);
  const sources = [...array(media.photos), ...array(media.videos), media.external];
  if (cover.original_img_url)
    sources.unshift({
      url: cover.original_img_url,
      type: "photo",
      width: cover.original_img_width,
      height: cover.original_img_height,
    });
  for (const raw of sources.slice(0, 6)) {
    const m = object(raw);
    const video = m.type !== "photo";
    const url = photo(video ? (m.thumbnail_url ?? m.url) : m.url);
    if (!url || result.some((item) => item.url === url)) continue;
    const dimension = (v: unknown) => (typeof v === "number" && v > 0 && v <= 30000 ? v : 1);
    result.push({
      url,
      video,
      alt: string(m.altText ?? m.alt_text).slice(0, 4096),
      width: dimension(m.width),
      height: dimension(m.height),
    });
  }
  return result;
}

function runs(p: ObjectMap, hasMedia: boolean, quoteId?: string): XPart[] {
  const raw = object(p.raw_text);
  const text = string(raw.text) || string(p.text);
  const facets = array(raw.facets)
    .slice(0, 512)
    .map(object)
    .sort((a, b) => Number(array(a.indices)[0]) - Number(array(b.indices)[0]));
  const parts: XPart[] = [];
  let offset = 0;
  for (const f of facets) {
    const [start, end] = array(f.indices);
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < offset ||
      end <= start ||
      end > text.length
    )
      continue;
    const slice = text.slice(start, end);
    const original = string(f.original);
    // Some long notes contain media offsets for the 280-character preview.
    // Never erase prose when an entity and the source text disagree.
    if (
      !original ||
      !(
        slice === original ||
        (f.type === "mention" && slice === "@" + original) ||
        (f.type === "hashtag" && slice === "#" + original)
      )
    )
      continue;
    const target = webLink(f.replacement);
    const isQuote = quoteId && target && xAddress(target)?.id === quoteId;
    let next: XPart | null;
    if (
      ((f.type === "media" && hasMedia) || (f.type === "url" && isQuote)) &&
      /^https:\/\/t\.co\/\w+$/.test(slice)
    ) {
      next = null;
    } else if ((f.type === "url" || f.type === "media") && webLink(slice)) {
      const href = webLink(slice)!;
      const article =
        target && !/^(?:x\.com|twitter\.com|t\.co)$/.test(new URL(target).hostname) ? target : undefined;
      next = { text: string(f.display).slice(0, 128) || slice, href, article };
    } else if (f.type === "mention" && username(slice.slice(1))) {
      next = { text: slice, href: "https://x.com/" + slice.slice(1) };
    } else if (f.type === "hashtag" && slice.startsWith("#")) {
      next = { text: slice, href: "https://x.com/hashtag/" + encodeURIComponent(slice.slice(1)) };
    } else continue;
    if (start > offset) parts.push({ text: text.slice(offset, start) });
    if (next) parts.push(next);
    offset = end;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) });
  return parts;
}

function content(p: ObjectMap, quotedId?: string): XContent | null {
  if (p.provider !== "twitter" || p.type !== "status") return null;
  const id = snowflake(p.id);
  const author = object(p.author);
  const author_id = snowflake(author.id);
  const handle = username(author.screen_name);
  if (!id || !author_id || !handle || author.protected === true) return null;
  const media = attachments(p);
  const article = object(p.article);
  const headline = string(article.title).trim().slice(0, 300) || undefined;
  const single = string(object(p.raw_text).text || p.text).trim();
  const redundant =
    single === headline ||
    /^https:\/\/(?:t\.co\/\w+|(?:x|twitter)\.com\/\w+\/article\/\d+)\/?$/.test(single);
  const parts = headline && redundant ? [] : runs(p, media.length > 0, quotedId);
  const { blocks, preview } = headline ? articleBlocks(article) : { blocks: undefined, preview: false };
  if (headline && !blocks?.length && string(article.preview_text))
    parts.push({ text: string(article.preview_text) });
  const choices = array(object(p.poll).choices)
    .slice(0, 4)
    .flatMap((row) => {
      const { label, count } = object(row);
      return typeof label === "string" && typeof count === "number" && count >= 0
        ? [{ label: label.slice(0, 300), votes: count }]
        : [];
    });
  if (
    !parts.some((run) => run.text.trim()) &&
    !media.length &&
    !choices.length &&
    !headline &&
    !quotedId
  )
    return null;
  const timestamp =
    typeof p.created_timestamp === "number"
      ? p.created_timestamp * 1000
      : Date.parse(string(p.created_at));
  return {
    id,
    author_id,
    handle,
    name: string(author.name).slice(0, 120) || handle,
    avatar: photo(author.avatar_url, true),
    published: timestamp > 0 && timestamp < 8.64e15 ? new Date(timestamp).toISOString() : "",
    parts,
    media,
    headline,
    article_id: snowflake(article.id) ?? undefined,
    blocks,
    sensitive: p.possibly_sensitive === true,
    preview,
    poll: choices.length ? choices : undefined,
    reposted_by: username(object(p.reposted_by).screen_name),
  };
}

export function normalizePost(input: unknown): XPost | null {
  const p = object(input);
  const quoted = content(object(p.quote));
  const post = content(p, quoted?.id);
  if (!post) return null;
  const parent = snowflake(object(p.replying_to).status);
  return {
    ...post,
    parent,
    quote: quoted ?? undefined,
    quote_missing: (!!p.quote && !quoted) || undefined,
    preview: post.preview || (!!p.replying_to && !parent),
  };
}

export function imageLinks(posts: XPost[]) {
  const images = (p: XContent) => [
    ...p.media.map((m) => m.url),
    ...(p.blocks?.flatMap((b) => (b.image ? [b.image.url] : [])) ?? []),
  ];
  const originals = posts.flatMap(images);
  const all = posts.flatMap((p) => (p.quote ? [p, p.quote] : [p]));
  const avatars = all.flatMap((p) => (p.avatar ? [p.avatar] : []));
  return new Set([...avatars.slice(0, 1), ...originals, ...avatars, ...all.flatMap(images)]);
}

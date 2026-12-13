import { configuration } from "./instance";
import { Store } from "./store";
import type { ServerContext } from "./types";

// Messages, Slack and other apps read these tags when someone pastes a reader link.
export type SharePreview = {
  title: string;
  description: string;
  imageUrl: string;
  largeImage: boolean;
  url: string;
};

const SHARE_PATH = /^\/s\/([a-f0-9]{32})\/?$/;

export function findSharePreview(env: ServerContext, path: string): SharePreview | null {
  const id = SHARE_PATH.exec(path)?.[1];
  const { origin, capabilities } = configuration(env);
  if (!id || !capabilities.public_sharing) return null;
  const share = new Store(env.DB).getPublicShareById(id);
  const content = share?.content;
  if (!share || !content || content.extractionStatus !== "complete") return null;
  const site = share.bookmark.siteName?.trim() || new URL(share.bookmark.url).hostname.replace(/^www\./, "");
  const minutes = Math.max(1, Math.ceil(content.wordCount / 230));
  return {
    title: content.title,
    description: [content.author?.trim(), site, `${minutes} min read`].filter(Boolean).join(" · "),
    imageUrl: share.bookmark.imageUrl ?? `${origin}/icons/icon-512.png`,
    largeImage: !!share.bookmark.imageUrl,
    url: `${origin}/s/${id}`,
  };
}

function escape(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );
}

export function withSharePreview(html: string, preview: SharePreview) {
  const tags = [
    ["og:type", "article"],
    ["og:site_name", "URL Keep"],
    ["og:title", preview.title],
    ["og:description", preview.description],
    ["og:image", preview.imageUrl],
    ["og:url", preview.url],
  ]
    .map(([property, content]) => `<meta property="${property}" content="${escape(content)}" />`)
    .concat(
      `<meta name="description" content="${escape(preview.description)}" />`,
      `<meta name="twitter:card" content="${preview.largeImage ? "summary_large_image" : "summary"}" />`,
      `<meta name="robots" content="noindex, nofollow" />`,
    )
    .join("\n    ");
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escape(preview.title)}</title>`)
    .replace("</head>", () => `    ${tags}\n  </head>`);
}

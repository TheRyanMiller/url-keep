export type ObjectMap = Record<string, unknown>;
export const object = (v: unknown): ObjectMap =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as ObjectMap) : {};
export const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const string = (v: unknown) => (typeof v === "string" ? v : "");
export const snowflake = (v: unknown) => (/^[1-9]\d{0,19}$/.test(string(v)) ? string(v) : null);
export const username = (v: unknown) => (/^[a-z0-9_]{1,15}$/i.test(string(v)) ? string(v) : undefined);

export function webLink(input: unknown) {
  try {
    const url = new URL(string(input).slice(0, 4096));
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    /* Keep plain text for unusable entities. */
  }
}

// Only request known media paths. Drop provider parameters, including tracking tokens.
export function photo(input: unknown, avatar = false) {
  const link = webLink(input);
  if (!link) return;
  const { origin, pathname } = new URL(link);
  if (
    origin !== "https://pbs.twimg.com" ||
    !/^\/(?:media|profile_images|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb|card_img)\/[A-Za-z0-9_.%/-]+$/.test(
      pathname,
    )
  )
    return;
  if (avatar) return origin + pathname.replace(/_200x200\./, "_normal.");
  return origin + pathname.replace(/\.(?:jpg|png|jpeg|webp)$/i, "") + "?format=jpg&name=900x900";
}

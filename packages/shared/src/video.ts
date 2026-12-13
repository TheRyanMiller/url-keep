export type Video = {
  provider: "youtube" | "vimeo" | "loom" | "file";
  id: string;
  start: number;
};

function seconds(value: string | null) {
  if (!value) return 0;
  const units = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(value);
  if (!units) return 0;
  const time = Number(units[1] ?? 0) * 3600 + Number(units[2] ?? 0) * 60 + Number(units[3] ?? 0);
  return time <= 604800 ? time : 0;
}

// Parse only known routes. The original URL retains timestamps and playlist context.
export function videoInfo(input: string): Video | null {
  if (!URL.canParse(input)) return null;
  const url = new URL(input);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/^www\./, "");
  const path = url.pathname;
  const start = seconds(
    url.searchParams.get("t") ??
      url.searchParams.get("start") ??
      new URLSearchParams(url.hash.slice(1)).get("t"),
  );
  let id;
  if (host === "youtu.be") id = /^\/([^/]+)\/?$/.exec(path)?.[1];
  if (
    ["youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com"].includes(host)
  ) {
    id = /^\/watch\/?$/.test(path)
      ? url.searchParams.get("v")
      : /^\/(?:shorts|embed|live|v)\/([^/]+)\/?$/.exec(path)?.[1];
  }
  if (id && /^[\w-]{11}$/.test(id)) return { provider: "youtube", id, start };
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const match = /^\/(?:video\/)?(\d+)\/?$/.exec(path);
    if (match && !url.searchParams.has("h")) return { provider: "vimeo", id: match[1], start };
  }
  if (host === "loom.com") {
    const match = /^\/share\/([a-zA-Z0-9_-]+)\/?$/.exec(path);
    if (match) return { provider: "loom", id: match[1], start };
  }
  if (url.protocol === "https:" && /\.(?:mp4|m4v|webm)$/i.test(path))
    return { provider: "file", id: "", start };
  return null;
}

export function videoIdentity(input: string) {
  const video = videoInfo(input);
  if (video?.provider === "youtube") return "https://www.youtube.com/watch?v=" + video.id;
  if (video?.provider === "vimeo") return "https://vimeo.com/" + video.id;
  return null;
}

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

// The one place that decides what a video is. Known routes only: the original URL keeps its
// timestamp and playlist. `id` is null for a watch page this app can't play itself, such as a
// private Vimeo link. That one is saved as a link and opens at the source.
function parse(input: string): (Omit<Video, "id"> & { id: string | null }) | null {
  if (!URL.canParse(input)) return null;
  const url = new URL(input);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname;
  const start = seconds(
    url.searchParams.get("t") ??
      url.searchParams.get("start") ??
      new URLSearchParams(url.hash.slice(1)).get("t"),
  );
  if (host === "youtu.be" || /^(?:m\.|music\.)?youtube\.com$|^youtube-nocookie\.com$/.test(host)) {
    const id =
      host === "youtu.be"
        ? /^\/([^/]+)\/?$/.exec(path)?.[1]
        : /^\/watch\/?$/.test(path)
          ? (url.searchParams.get("v") ?? "")
          : /^\/(?:shorts|embed|live|v)\/([^/]+)\/?$/.exec(path)?.[1];
    if (id === undefined && !/^\/(?:clip|playlist)(?:\/|$)/.test(path)) return null;
    return { provider: "youtube", id: id && /^[\w-]{11}$/.test(id) ? id : null, start };
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const id = /^\/(?:video\/)?(\d+)(\/.*)?$/.exec(path);
    if (!id) {
      if (/^\/(?:showcase|channels|groups)\//.test(path)) return { provider: "vimeo", id: null, start };
      return null;
    }
    const open = (!id[2] || id[2] === "/") && !url.searchParams.has("h");
    return { provider: "vimeo", id: open ? id[1] : null, start };
  }
  if (host === "loom.com") {
    if (!/^\/(?:share|embed|folder)\//.test(path)) return null;
    return { provider: "loom", id: /^\/share\/([a-zA-Z0-9_-]+)\/?$/.exec(path)?.[1] ?? null, start };
  }
  if (url.protocol === "https:" && /\.(?:mp4|m4v|webm)$/i.test(path))
    return { provider: "file", id: "", start };
  return null;
}

// A video this app can play.
export function videoInfo(input: string): Video | null {
  const video = parse(input);
  return video && video.id !== null ? { ...video, id: video.id } : null;
}

// Any video page, playable here or not. These are never read as articles.
export function isVideoPage(input: string) {
  return parse(input) !== null;
}

// The same video saved from different links is one bookmark.
export function videoIdentity(input: string) {
  const video = videoInfo(input);
  if (video?.provider === "youtube") return "https://www.youtube.com/watch?v=" + video.id;
  if (video?.provider === "vimeo") return "https://vimeo.com/" + video.id;
  if (video?.provider === "loom") return "https://www.loom.com/share/" + video.id;
  return null;
}

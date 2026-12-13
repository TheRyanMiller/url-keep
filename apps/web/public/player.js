// This isolated document is the only surface that loads YouTube's SDK.
const query = new URLSearchParams(location.hash.slice(1));
const id = query.get("id");
let player;
let timer;
const send = (data) => {
  if (window.webkit?.messageHandlers?.playback)
    window.webkit.messageHandlers.playback.postMessage(data);
  else parent.postMessage(data, location.origin);
};
function checkpoint(ended = false) {
  const duration = player?.getDuration?.();
  if (duration > 0)
    send({
      position: Math.floor(player.getCurrentTime()),
      duration: Math.floor(duration),
      watched: ended,
    });
}
function onYouTubeIframeAPIReady() {
  player = new YT.Player("player", {
    videoId: id,
    host: "https://www.youtube-nocookie.com",
    playerVars: {
      playsinline: 1,
      autoplay: 1,
      origin: location.origin,
      start: Number(query.get("start")) || 0,
    },
    events: {
      onReady() {
        send({ ready: true });
      },
      onError() {
        send({ failed: true });
      },
      onStateChange({ data }) {
        clearInterval(timer);
        if (data === YT.PlayerState.PLAYING) {
          send({ playing: true });
          timer = setInterval(checkpoint, 15000);
        }
        if (data === YT.PlayerState.PAUSED || data === YT.PlayerState.ENDED)
          checkpoint(data === YT.PlayerState.ENDED);
      },
    },
  });
}
window.addEventListener("message", (e) => {
  if (e.source === parent && e.data?.pause) player?.pauseVideo?.();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && player?.getPlayerState?.() === 1) checkpoint();
});
if (/^[\w-]{11}$/.test(id || "")) {
  const api = document.createElement("script");
  api.src = "https://www.youtube.com/iframe_api";
  api.onerror = () => send({ failed: true });
  document.head.append(api);
}

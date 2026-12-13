// Keep provider code inside the cross-origin embed. Both clients receive only
// normalized playback events from this page.
const query = new URLSearchParams(location.hash.slice(1));
const id = query.get("id");
const host = "https://www.youtube-nocookie.com";
const frame = document.getElementById("player");
const send = (data) => {
  if (window.webkit?.messageHandlers?.playback)
    window.webkit.messageHandlers.playback.postMessage(data);
  else parent.postMessage(data, location.origin);
};
const post = (data) => frame.contentWindow.postMessage(JSON.stringify(data), host);
const command = (func, ...args) => post({ event: "command", func, args });
let position = 0,
  duration = 0,
  state = -1,
  last = 0;
function checkpoint() {
  if (duration > 0 && (position > 0 || state === 0)) {
    last = Date.now();
    send({ position, duration, watched: state === 0 });
  }
}
let timer;
window.addEventListener("message", (event) => {
  if (event.source === parent && event.origin === location.origin && event.data?.pause) {
    command("pauseVideo");
    return;
  }
  if (
    event.source !== frame.contentWindow ||
    event.origin !== host ||
    typeof event.data !== "string"
  )
    return;
  let data;
  try {
    data = JSON.parse(event.data);
  } catch {
    return;
  }
  if (data?.event === "onReady" || data?.event === "initialDelivery") {
    clearInterval(timer);
    send({ ready: true });
    command("addEventListener", "onError");
  }
  if (data?.event === "onError") send({ failed: true });
  if (data?.event !== "infoDelivery" && data?.event !== "initialDelivery") return;
  const info = data.info;
  if (Number.isFinite(info?.currentTime)) position = Math.floor(info.currentTime);
  if (Number.isFinite(info?.duration)) duration = Math.floor(info.duration);
  if (Number.isInteger(info?.playerState) && info.playerState !== state) {
    state = info.playerState;
    if (state === 1) send({ playing: true });
    if (state === 2 || state === 0) checkpoint();
  }
  if (state === 1 && Date.now() - last > 15000) checkpoint();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && state === 1) checkpoint();
});
if (/^[\w-]{11}$/.test(id || "")) {
  const params = new URLSearchParams({
    playsinline: "1",
    autoplay: "1",
    enablejsapi: "1",
    origin: location.origin,
    start: String(Number(query.get("start")) || 0),
  });
  frame.src = host + "/embed/" + id + "?" + params;
  let attempts = 0;
  timer = setInterval(() => {
    post({ event: "listening", id: 1 });
    if (++attempts >= 40) clearInterval(timer);
  }, 250);
}

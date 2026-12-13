// Apply the saved appearance before the first paint, including offline launches.
// theme.ts owns these choices; this only has to agree with what it will apply.
(() => {
  const root = document.documentElement;
  const faces = { classic: "mono", press: "serif", calm: "sans" };
  let theme, style, face;
  try {
    theme = localStorage.getItem("url_keep_theme");
    style = localStorage.getItem("url_keep_style");
    face = localStorage.getItem("url_keep_typeface");
  } catch {}
  if (theme !== "dark" && theme !== "light") {
    theme = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  if (!Object.hasOwn(faces, style)) style = "classic";
  root.dataset.theme = theme;
  root.dataset.style = style;
  root.dataset.typeface = Object.values(faces).includes(face) ? face : faces[style];

  // The browser's bars start in the chosen scheme even when the system is in the other one.
  const bars = document.querySelectorAll('meta[name="theme-color"]');
  const chosen = [...bars].find((bar) => bar.getAttribute("media")?.includes(theme));
  if (chosen) for (const bar of bars) bar.content = chosen.content;
})();

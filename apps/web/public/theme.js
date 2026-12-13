// Apply the saved appearance before the first paint, including offline launches.
(() => {
  const root = document.documentElement;
  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = dark ? "dark" : "light";
  try {
    const theme = localStorage.getItem("url_keep_theme");
    if (theme === "dark" || theme === "light") root.dataset.theme = theme;
    root.dataset.style = localStorage.getItem("url_keep_style") || "classic";
    root.dataset.typeface = localStorage.getItem("url_keep_typeface") || "mono";
  } catch {}
})();

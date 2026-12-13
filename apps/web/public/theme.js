try {
  if (
    /^\/(?:read|s)\//.test(window.location.pathname) &&
    window.localStorage.getItem("url_keep_reader_theme") === "dark"
  ) {
    document.documentElement.dataset.readerTheme = "dark";
  }
} catch {}

const KEY = "url_keep_reloaded";
// A second failure this soon after loading the page again has another cause.
const WINDOW = 10_000;

/**
 * Loads a part of the app that is fetched on first use. An update replaces those files, so a page
 * left open across one asks for a file that is gone. Loading the page again gets the current app.
 */
export function freshImport<T>(load: () => Promise<T>, reload = () => location.reload()) {
  return load().catch((error: unknown) => {
    if (Date.now() - Number(sessionStorage.getItem(KEY)) < WINDOW) throw error;
    sessionStorage.setItem(KEY, String(Date.now()));
    reload();
    // The page is leaving. Stay pending so the screen does not fail first.
    return new Promise<T>(() => {});
  });
}

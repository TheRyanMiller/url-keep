import { useEffect, useState, type ComponentType } from "react";
import { Link } from "react-router-dom";
import { freshImport } from "./fresh-import";
import { TransitionHold } from "./screen-transition";

// A Suspense fallback can hold even an installed screen for another 300 ms. Use the
// existing screen transition until the module arrives, then reveal it immediately.
export function onDemand<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  { inline = false } = {},
) {
  let loaded: ComponentType<Props> | undefined;
  let pending: Promise<ComponentType<Props>> | undefined;

  return function OnDemand(props: Props) {
    const [View, setView] = useState(() => loaded);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (View) return;
      if (failed) {
        const retry = () => setFailed(false);
        window.addEventListener("online", retry);
        return () => window.removeEventListener("online", retry);
      }
      let active = true;
      // A missing optional control or an offline cache miss must not reload the whole app.
      pending ??= (inline || navigator.onLine === false ? load() : freshImport(load))
        .then(component => loaded = component)
        .finally(() => { pending = undefined; });
      void pending.then(
        component => { if (active) setView(() => component); },
        () => { if (active) setFailed(true); },
      );
      return () => { active = false; };
    }, [View, failed]);

    if (View) return <View {...props} />;
    if (failed) return (
      <div className={inline ? "muted" : "page app-status"} role="status">
        {inline ? "Audio controls unavailable. " : "Couldn’t open this page. "}
        <button className="text-action" type="button" onClick={() => setFailed(false)}>retry</button>
        {!inline && <> · <Link to="/">back to library</Link></>}
      </div>
    );
    return inline ? null : <><TransitionHold /><p className="page app-status shown-if-slow" role="status">opening…</p></>;
  };
}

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
    const [failure, setFailure] = useState<"offline" | "error">();
    useEffect(() => {
      if (View) return;
      if (failure) {
        const retry = () => setFailure(undefined);
        window.addEventListener("online", retry);
        // The connection may have returned before the failed import settled.
        if (failure === "offline" && navigator.onLine) retry();
        return () => window.removeEventListener("online", retry);
      }
      let active = true;
      const offline = navigator.onLine === false;
      // A missing optional control or an offline cache miss must not reload the whole app.
      pending ??= (inline || offline ? load() : freshImport(load))
        .then(component => loaded = component)
        .finally(() => { pending = undefined; });
      void pending.then(
        component => { if (active) setView(() => component); },
        () => { if (active) setFailure(offline ? "offline" : "error"); },
      );
      return () => { active = false; };
    }, [View, failure]);

    if (View) return <View {...props} />;
    if (failure) return (
      <div className={inline ? "muted" : "page app-status"} role="status">
        {inline ? "Audio controls unavailable. " : "Couldn’t open this page. "}
        <button className="text-action" type="button" onClick={() => setFailure(undefined)}>retry</button>
        {!inline && <> · <Link to="/">back to library</Link></>}
      </div>
    );
    return inline ? null : <><TransitionHold /><p className="page app-status shown-if-slow" role="status">opening…</p></>;
  };
}

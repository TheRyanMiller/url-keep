import { useEffect, useState, useSyncExternalStore } from "react";
import { haptic } from "./haptics";

// One quiet channel for feedback: a transient toast for the result of an action,
// and keyed notices that stay until the condition behind them clears.
type Tone = "info" | "error";
type ToastItem = { id: number; message: string; tone: Tone };
export type Notice = { message: string; action?: { label: string; run: () => void } };
type State = { toast: ToastItem | null; notices: ReadonlyArray<Notice & { key: string }> };

const TOAST_MS = 2600;
const ERROR_TOAST_MS = 4800;
const EXIT_MS = 140;
let state: State = { toast: null, notices: [] };
let nextId = 1;
const listeners = new Set<() => void>();

function update(next: State) {
  state = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function show(message: string, tone: Tone) {
  update({ ...state, toast: { id: nextId++, message, tone } });
}

/** Confirms a finished action. Pair it with the tap that caused it. */
export function toast(message: string) {
  haptic("success");
  show(message, "info");
}

toast.error = (message: string) => {
  haptic("error");
  show(message, "error");
};

/** Shows a message without tactile feedback, for events the user did not trigger. */
toast.info = (message: string) => show(message, "info");

export function setNotice(key: string, notice: Notice | null) {
  const notices = state.notices.filter((item) => item.key !== key);
  if (notice) notices.push({ ...notice, key });
  else if (notices.length === state.notices.length) return;
  update({ ...state, notices });
}

export function Toaster() {
  const { toast: current, notices } = useSyncExternalStore(subscribe, () => state);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!current) return;
    setLeaving(false);
    const visible = current.tone === "error" ? ERROR_TOAST_MS : TOAST_MS;
    const leave = window.setTimeout(() => setLeaving(true), visible);
    const remove = window.setTimeout(() => {
      if (state.toast?.id === current.id) update({ ...state, toast: null });
    }, visible + EXIT_MS);
    return () => {
      window.clearTimeout(leave);
      window.clearTimeout(remove);
    };
  }, [current]);

  return (
    <div className="toast-region">
      {notices.map((notice) => (
        <div className="toast" key={notice.key} role="alert">
          <span>{notice.message}</span>
          {notice.action ? (
            <button className="toast-action" onClick={notice.action.run} type="button">
              {notice.action.label}
            </button>
          ) : null}
        </div>
      ))}
      <div aria-live="polite" role="status">
        {current ? (
          <div
            className="toast"
            data-leaving={leaving || undefined}
            data-tone={current.tone}
            key={current.id}
          >
            {current.message}
          </div>
        ) : null}
      </div>
    </div>
  );
}

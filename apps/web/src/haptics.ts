// Tactile feedback for touch devices. Android uses the Vibration API. iOS has no
// vibration API, so a hidden switch control is toggled instead: Safari 17.4 and
// later tick the Taptic Engine when a switch changes. Later iOS releases may ignore
// scripted toggles, in which case this silently does nothing.

export type Haptic = "selection" | "light" | "success" | "warning" | "error";

const STORAGE_KEY = "url_keep_haptics";
const VIBRATION: Record<Haptic, number[]> = {
  selection: [8],
  light: [12],
  success: [12, 70, 18],
  warning: [22, 90, 22],
  error: [26, 60, 26, 60, 26],
};
const TICKS: Record<Haptic, number> = { selection: 1, light: 1, success: 2, warning: 2, error: 3 };
const TICK_GAP_MS = 110;

export function hapticsSupport(): "vibrate" | "switch" | null {
  if (typeof navigator === "undefined" || typeof document === "undefined") return null;
  // Desktop browsers expose vibrate() too, but only a touch device has a motor behind it.
  if (!window.matchMedia?.("(pointer: coarse)").matches) return null;
  if (typeof navigator.vibrate === "function") return "vibrate";
  return "switch" in HTMLInputElement.prototype ? "switch" : null;
}

export function hapticsEnabled() {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setHapticsEnabled(enabled: boolean) {
  try {
    if (enabled) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, "off");
  } catch {
    // The preference is best effort.
  }
}

function tick() {
  const label = document.createElement("label");
  label.ariaHidden = "true";
  label.style.display = "none";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("switch", "");
  label.append(input);
  document.head.append(label);
  label.click();
  label.remove();
}

export function haptic(kind: Haptic = "light") {
  const support = hapticsSupport();
  if (!support || !hapticsEnabled()) return;
  try {
    if (support === "vibrate") {
      navigator.vibrate(VIBRATION[kind]);
      return;
    }
    tick();
    for (let index = 1; index < TICKS[kind]; index += 1) window.setTimeout(tick, index * TICK_GAP_MS);
  } catch {
    // Feedback is decorative.
  }
}

// A real switch already ticks natively on iOS, so only other platforms need help.
export function switchHaptic() {
  if (hapticsSupport() === "vibrate") haptic("selection");
}

// Elements opt in with data-haptic="light" and the like, which keeps feedback
// declarative and inside the tap gesture that iOS requires.
export function installHaptics() {
  const onClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target.closest("[data-haptic]") : null;
    if (!target || target.matches(":disabled, [aria-disabled='true']")) return;
    haptic((target.getAttribute("data-haptic") as Haptic) || "light");
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

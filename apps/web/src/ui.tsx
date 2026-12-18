import { ApiError } from "@url-keep/api-client";
import { ArrowLeft, Eye, EyeOff, Info, LockKeyhole, RefreshCw, WifiOff, X, type LucideIcon } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { hapticsEnabled, switchHaptic } from "./haptics";
import { detectStandaloneMode } from "./pwa";

export async function copyToClipboard(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  const input = document.createElement("textarea");
  input.value = value;
  input.setAttribute("readonly", "");
  input.style.position = "absolute";
  input.style.left = "-9999px";
  const focused = document.activeElement;
  (document.querySelector("dialog[open]") ?? document.body).append(input);
  try {
    input.select();
    if (!document.execCommand("copy")) throw new Error("copy failed");
  } finally {
    input.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

function useStandaloneMode() {
  const getStandaloneMode = () => {
    const media = window.matchMedia("(display-mode: standalone)");
    const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
    return detectStandaloneMode(iosStandalone, media.matches);
  };
  const [standalone, setStandalone] = useState(getStandaloneMode);

  useEffect(() => {
    const media = window.matchMedia("(display-mode: standalone)");
    const update = () => {
      const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
      setStandalone(detectStandaloneMode(iosStandalone, media.matches));
    };
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  return standalone;
}

export function StandaloneControls({
  reload = () => window.location.reload(),
}: {
  reload?: () => void;
}) {
  if (!useStandaloneMode()) return null;
  return (
    <span className="standalone-controls">
      <button
        aria-label="refresh"
        className="icon-button"
        data-haptic="light"
        onClick={reload}
        title="Refresh"
        type="button"
      >
        <RefreshCw aria-hidden="true" size={16} strokeWidth={1.75} />
      </button>
    </span>
  );
}

export function formatError(caught: unknown, fallback: string) {
  if (caught instanceof ApiError) {
    if (caught.code === "invalid_response") {
      return "the server returned something unexpected";
    }
    return caught.message;
  }

  return caught instanceof Error ? caught.message : fallback;
}

export function getDomain(value: string) {
  try {
    return new URL(value).hostname;
  } catch {
    return value;
  }
}

export function estimateReadMinutes(wordCount: number) {
  return Math.max(1, Math.ceil(wordCount / 230));
}

export function BrandLogo() {
  return (
    <Link aria-label="URL Keep home" className="brand-mark" to="/">
      <img alt="URL Keep" height={100} src="/url-keep-logo.svg" width={500} />
    </Link>
  );
}

export function OfflineIndicator() {
  return (
    <span className="offline-indicator" title="Offline">
      <WifiOff aria-label="Offline" role="img" size={17} />
    </span>
  );
}

export function Unavailable({ icon: Icon, title, children }: {
  icon: LucideIcon;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="empty" role="status">
      <Icon aria-hidden="true" className="empty-icon" size={32} strokeWidth={1.6} />
      <h1>{title}</h1>
      {children}
    </section>
  );
}

/** Back restores the actual list entry, including its filters, loaded pages and scroll position.
 * A direct visit, or opening the link in another tab, has a useful destination too. */
export function BackLink({ fallback = "/", label = "Back to library" }: { fallback?: string; label?: string }) {
  const { state } = useLocation();
  const navigate = useNavigate();
  const from = (state as { from?: string } | null)?.from;
  return (
    <Link
      aria-label={label}
      className="icon-button reader-back-link"
      onClick={(event) => {
        if (from && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
          event.preventDefault();
          navigate(-1);
        }
      }}
      title={label}
      to={from || fallback}
    >
      <ArrowLeft aria-hidden="true" size={21} strokeWidth={1.85} />
    </Link>
  );
}

const shortDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const fullDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const monthName = new Intl.DateTimeFormat("en-US", { month: "long" });

export function formatDate(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return (date.getFullYear() === new Date().getFullYear() ? shortDay : fullDay).format(date);
}

/**
 * The heading a save falls under in the list: the day while it is recent, then the month, with
 * the year once that is not this one. Days are counted on the reader's own calendar.
 */
export function dateGroup(value: string, now = new Date()) {
  const date = new Date(value);
  const day = (moment: Date) => new Date(moment.getFullYear(), moment.getMonth(), moment.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (!(days > 0)) return "Today";
  if (days === 1) return "Yesterday";
  if (days <= 6) return "This week";
  const month = monthName.format(date);
  return date.getFullYear() === now.getFullYear() ? month : `${month} ${date.getFullYear()}`;
}

/** The playing mark: five bars, moving while there is sound. */
export function Bars({ moving }: { moving: boolean }) {
  return (
    <span aria-hidden="true" className="bars" data-moving={moving || undefined}>
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

/** Closes a popover on Escape, or on a press or focus move outside its container. */
export function useDismiss(
  open: boolean,
  container: RefObject<HTMLElement | null>,
  onDismiss: (reason: "escape" | "outside") => void,
) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) {
        dismiss.current("outside");
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss.current("escape");
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, container]);
}

/** Anchor a popup to its control and keep it between the toolbar and the player. */
export function usePopupPosition(open: boolean, control: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = control.current;
    const panel = anchor?.querySelector<HTMLElement>(".menu, .reader-preferences-menu");
    if (!anchor || !panel) return;

    function position() {
      if (!anchor || !panel) return;
      const parent = panel.offsetParent;
      if (!parent) return;
      const rect = anchor.getBoundingClientRect();
      const bounds = parent.getBoundingClientRect();
      const header = document.querySelector(".library-header, .page-header");
      const player = document.querySelector(".audio-dock");
      const onPlayer = player?.contains(anchor);
      const top = header && !header.contains(anchor) ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
      const bottom = player && !onPlayer ? player.getBoundingClientRect().top : window.innerHeight;
      const edge = player && onPlayer ? player.getBoundingClientRect().top : rect.top;
      const below = bottom - rect.bottom - 16;
      const above = edge - top - 16;
      const flip = onPlayer || (below < panel.scrollHeight + 2 && above > below);

      panel.dataset.side = flip ? "top" : "bottom";
      panel.style.maxHeight = Math.max(48, flip ? above : below) + "px";
      panel.style.top = flip ? "auto" : rect.bottom - bounds.top + 6 + "px";
      panel.style.bottom = flip ? bounds.bottom - edge + 6 + "px" : "auto";
      const right = Math.min(rect.right, document.documentElement.clientWidth - 6);
      panel.style.left = Math.max(12, right - panel.offsetWidth) - bounds.left + "px";
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, { passive: true });
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position);
    };
  }, [open, control]);
}

/** Identical mouse, touch and keyboard behavior for actions and playback speed. */
export function useMenu<Container extends HTMLElement>() {
  const container = useRef<Container>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const focus = useRef<"first" | "last" | "current">("current");
  const id = useId();

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  useDismiss(open, container, reason => reason === "escape" ? close() : setOpen(false));
  usePopupPosition(open, container);
  useLayoutEffect(() => {
    if (!open) return;
    const items = container.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)');
    if (!items?.length) return;
    const checked = focus.current === "current"
      ? container.current?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)')
      : null;
    const item = checked ?? items[focus.current === "last" ? items.length - 1 : 0];
    if (item) focusMenuItem(item);
  }, [open]);

  const button = {
    ref: trigger,
    "aria-expanded": open,
    "aria-controls": open ? id : undefined,
    "aria-haspopup": "menu" as const,
    onClick() {
      focus.current = "current";
      setOpen(!open);
    },
    onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      focus.current = event.key === "ArrowUp" ? "last" : "first";
      setOpen(true);
    },
  };
  const panel = {
    id,
    role: "menu",
    onKeyDown: moveMenuFocus,
    onClick(event: ReactMouseEvent) {
      if ((event.target as Element).closest('[role^="menuitem"]')) close();
    },
  };
  return { container, button, panel, open };
}

/** Scroll only the panel. Scrolling the page can flip a menu out from under the pointer. */
function focusMenuItem(item: HTMLElement) {
  item.focus({ preventScroll: true });
  const panel = item.closest<HTMLElement>('[role="menu"]');
  if (!panel) return;
  const top = item.offsetTop;
  if (top < panel.scrollTop) panel.scrollTop = top;
  else if (top + item.offsetHeight > panel.scrollTop + panel.clientHeight) {
    panel.scrollTop = top + item.offsetHeight - panel.clientHeight;
  }
}

/** Arrow, Home and End keys move between the enabled items of a menu. */
function moveMenuFocus(event: ReactKeyboardEvent<HTMLElement>) {
  const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)'),
  ];
  if (!items.length) return;
  event.preventDefault();
  const current = items.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  focusMenuItem(items[next]!);
}

/**
 * The one modal surface. It centers on wide screens and becomes a bottom sheet on
 * phones; dialogs with a text field pass placement="top" to stay above the keyboard.
 * Mark the element that should receive focus with data-autofocus.
 */
export function Dialog({
  title,
  onClose,
  busy = false,
  dismissable = true,
  placement = "auto",
  className,
  children,
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  dismissable?: boolean;
  placement?: "auto" | "top";
  className?: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  const titleId = useId();

  // Close while the dialog is still connected so the browser can restore its opener.
  useLayoutEffect(() => {
    const element = dialog.current!;
    if (!element.open) element.showModal();
    element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      if (element.open) element.close();
    };
  }, []);

  return (
    <dialog
      aria-labelledby={titleId}
      className={`dialog${className ? ` ${className}` : ""}`}
      data-placement={placement}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && pressedBackdrop.current && !busy) onClose();
      }}
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      ref={dialog}
    >
      <div className="dialog-surface">
        <header className="dialog-header">
          <h2 id={titleId}>{title}</h2>
          {dismissable ? (
            <button
              aria-label="close"
              className="icon-button"
              disabled={busy}
              onClick={onClose}
              type="button"
            >
              <X aria-hidden="true" size={17} />
            </button>
          ) : null}
        </header>
        {children}
      </div>
    </dialog>
  );
}

/**
 * Detail that would crowd the page, kept one tap, hover or focus away. The text
 * stays in the document while closed, so a control can name it in aria-describedby.
 */
export function InfoTip({ id, label, children }: { id?: string; label: string; children: ReactNode }) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;
  const container = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const ownId = useId();
  const tipId = id ?? ownId;

  const close = () => {
    setHovered(false);
    setPinned(false);
  };
  useDismiss(open, container, close);

  // Center the bubble on its icon, then pull it back inside the viewport.
  useLayoutEffect(() => {
    const tip = bubble.current;
    const anchor = container.current?.getBoundingClientRect();
    if (!open || !tip || !anchor) return;
    const margin = 12;
    const width = tip.offsetWidth;
    const centered = anchor.left + anchor.width / 2 - width / 2;
    const limit = document.documentElement.clientWidth - margin - width;
    tip.style.left = `${Math.max(margin, Math.min(centered, limit)) - anchor.left}px`;
    const needed = tip.offsetHeight + margin;
    tip.dataset.side =
      window.innerHeight - anchor.bottom < needed && anchor.top > needed ? "top" : "bottom";
  }, [open]);

  return (
    <span
      className="info-tip"
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setHovered(false);
      }}
      ref={container}
    >
      <button
        aria-describedby={tipId}
        aria-expanded={open}
        aria-label={label}
        className="info-tip-trigger"
        data-haptic="selection"
        onBlur={close}
        onClick={() => setPinned((value) => !value)}
        onFocus={(event) => {
          try {
            if (event.target.matches(":focus-visible")) setHovered(true);
          } catch {
            // Without :focus-visible, a click or Enter still opens it.
          }
        }}
        type="button"
      >
        <Info aria-hidden="true" size={14} strokeWidth={1.75} />
      </button>
      <span className="info-tip-bubble" hidden={!open} id={tipId} ref={bubble} role="tooltip">
        <span className="info-tip-text">{children}</span>
      </span>
    </span>
  );
}

/** A real switch control, so iOS supplies its own tick when it is tapped. */
export function Switch({
  onChange,
  ...input
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "role" | "className">) {
  return (
    <input
      {...input}
      {...(hapticsEnabled() && { switch: "" })}
      className="switch"
      onChange={(event) => {
        switchHaptic();
        onChange?.(event);
      }}
      role="switch"
      type="checkbox"
    />
  );
}

/** Slide only the ink under the selection. Text and hit targets stay still. */
export function useSelectionMark(value: string) {
  const mark = useRef<HTMLSpanElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const line = mark.current;
    const from = previous.current;
    const to = line?.parentElement;
    previous.current = to ?? null;
    if (!line?.animate || !from?.isConnected || !to || from === to ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const start = from.getBoundingClientRect();
    const end = to.getBoundingClientRect();
    if (!end.width || Math.abs(start.top - end.top) > 1) return;
    const x = start.left - end.left + (start.width - end.width) / 2;
    line.animate(
      [{ transform: `translateX(${x}px) scaleX(${start.width / end.width})` }, { transform: "none" }],
      { duration: 200, easing: "cubic-bezier(.2, 0, 0, 1)" },
    );
  }, [value]);
  return <span ref={mark} aria-hidden className="selection-mark" />;
}

// Let people compare adjacent choices with the keyboard. Use the click path so
// the reader can pin the current passage before any typography change.
export function selectWithArrows(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[aria-pressed]:enabled"));
  const index = items.indexOf(event.target as HTMLButtonElement);
  if (index === -1) return;
  event.preventDefault();
  const step = event.key === "ArrowLeft" ? -1 : 1;
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : (index + step + items.length) % items.length;
  if (index === next) return;
  items[next]!.focus();
  items[next]!.click();
}

export function Segmented<Value extends string>({
  disabled,
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  disabled?: boolean;
  options: ReadonlyArray<{ value: Value; label: ReactNode; name?: string }>;
  value: Value;
  onChange: (value: Value) => void;
}) {
  const selection = useSelectionMark(value);
  return (
    <span aria-label={label} className="segmented" role="group" onKeyDown={selectWithArrows}>
      {options.map((option) => (
        <button
          aria-label={option.name}
          aria-pressed={option.value === value}
          data-haptic="selection"
          disabled={disabled}
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          {option.value === value && selection}
          {option.label}
        </button>
      ))}
    </span>
  );
}

export function PasswordField({
  label,
  ...input
}: { label: string } & Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="input-affix">
        <LockKeyhole aria-hidden="true" size={17} />
        <input {...input} id={id} type={visible ? "text" : "password"} />
        <button
          aria-label={visible ? "hide password" : "show password"}
          aria-pressed={visible}
          className="input-affix-action"
          onClick={() => setVisible((value) => !value)}
          type="button"
        >
          {visible ? <EyeOff aria-hidden="true" size={18} /> : <Eye aria-hidden="true" size={18} />}
        </button>
      </span>
    </div>
  );
}

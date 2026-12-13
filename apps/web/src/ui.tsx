import { ApiError } from "@url-keep/api-client";
import { ArrowLeft, Info, Plus, RefreshCw, Settings, X } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { switchHaptic } from "./haptics";
import { detectStandaloneMode } from "./pwa";
import { useOffline } from "./session";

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
        className="icon-button icon-button-outline"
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
    <Link aria-label="url-keep home" className="brand-mark" to="/">
      <img alt="URL Keep" height={100} src="/url-keep-logo.svg" width={444} />
    </Link>
  );
}

export function PageHeader({ back }: { back?: boolean }) {
  const { online } = useOffline();
  const { search } = useLocation();
  return (
    <header className="page-header">
      <BrandLogo />
      <nav className="nav" aria-label="main">
        {!online && <span className="badge">offline</span>}
        <StandaloneControls />
        {back ? (
          <Link className="nav-back" to="/">
            <ArrowLeft aria-hidden="true" size={16} /> list
          </Link>
        ) : (
          <>
            <Link
              className="button"
              data-haptic="light"
              state={{ modal: true }}
              to={{ pathname: "/add", search }}
            >
              <Plus aria-hidden="true" size={16} /> add url
            </Link>
            <Link
              aria-label="settings"
              className="icon-button icon-button-outline"
              title="Settings"
              to="/settings"
            >
              <Settings aria-hidden="true" size={18} strokeWidth={1.7} />
            </Link>
          </>
        )}
      </nav>
    </header>
  );
}

export function formatDate(value: string) {
  const date = new Date(value);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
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

/** Arrow, Home and End keys move between the enabled items of a menu. */
export function moveMenuFocus(event: ReactKeyboardEvent<HTMLElement>) {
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
  items[next]!.focus();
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

  useEffect(() => {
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
      {...{ switch: "" }}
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
  return (
    <span aria-label={label} className="segmented" role="group">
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
        <input {...input} id={id} type={visible ? "text" : "password"} />
        <button
          aria-label={visible ? "hide password" : "show password"}
          aria-pressed={visible}
          className="input-affix-action"
          onClick={() => setVisible((value) => !value)}
          type="button"
        >
          {visible ? "hide" : "show"}
        </button>
      </span>
    </div>
  );
}

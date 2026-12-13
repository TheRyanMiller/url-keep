import { ApiError } from "@url-keep/api-client";
import { ArrowLeft, Plus, RefreshCw, Settings } from "lucide-react";
import { Link } from "react-router-dom";
import { useEffect, useState } from "react";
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
  document.body.append(input);
  input.select();

  const copied = document.execCommand("copy");
  input.remove();

  if (!copied) {
    throw new Error("copy failed");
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

export function StandaloneControls({ reload = () => window.location.reload() }: { reload?: () => void }) {
  if (!useStandaloneMode()) return null;
  return (
    <span className="standalone-controls">
      <button
        aria-label="refresh"
        className="icon-action standalone-action"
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
  return (
    <header className="page-header row-between">
      <BrandLogo />
      <nav className="nav" aria-label="main">
        {!online && <span className="offline-badge">offline</span>}
        <StandaloneControls />
        {back ? (
          <Link className="text-action" to="/">
            <ArrowLeft size={16} /> list
          </Link>
        ) : (
          <>
            <Link className="button" to="/add">
              <Plus size={16} /> add url
            </Link>
            <Link aria-label="settings" title="Settings" className="icon-action" to="/settings">
              <Settings size={19} strokeWidth={1.7} />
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

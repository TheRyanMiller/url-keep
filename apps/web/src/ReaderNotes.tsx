import { X } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

type OpenNote = { marker: HTMLButtonElement; pinned: boolean };

function reference(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLButtonElement>("button.reader-noteref") : null;
}

// Never replace the prose or the focused marker while toggling a note.
const Prose = memo(function Prose({ html }: { html: string }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
});

export function ReaderNotes({ html, notes, size }: {
  html: string; notes: Map<string, string>; size: string;
}) {
  const [open, setOpen] = useState<OpenNote | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const keepOpen = () => window.clearTimeout(timer.current);
  const leave = () => {
    keepOpen();
    timer.current = window.setTimeout(() => setOpen(current => current?.pinned ? current : null), 180);
  };
  useEffect(() => {
    setOpen(null);
    return keepOpen;
  }, [html]);

  useLayoutEffect(() => {
    const box = panel.current;
    if (!open || !box) return;
    const { marker, pinned } = open;
    const position = () => {
      const rect = marker.getBoundingClientRect();
      const { innerWidth: width, innerHeight: height } = window;
      const below = rect.bottom + 8;
      const top = below + box.offsetHeight < height - 12 ? below : rect.top - box.offsetHeight - 8;
      const left = (rect.left + rect.right - box.offsetWidth) / 2;
      box.style.setProperty("--note-left", Math.max(12, Math.min(left, width - box.offsetWidth - 12)) + "px");
      box.style.setProperty("--note-top", Math.max(12, top) + "px");
    };
    position();
    marker.setAttribute("aria-expanded", "true");
    if (pinned) box.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (event.target instanceof Node && !box.contains(event.target) && !reference(event.target)) setOpen(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(null);
      if (pinned) marker.focus({ preventScroll: true });
    };
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      marker.removeAttribute("aria-expanded");
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (!notes.size) return <div className={`reader-content reader-content-size-${size}`}
    dangerouslySetInnerHTML={{ __html: html }} />;
  const active = open && notes.get(open.marker.value);
  return (
    <>
      <div className={`reader-content reader-content-size-${size}`}
        onPointerOver={event => {
          const marker = reference(event.target);
          if (!marker || event.pointerType === "touch" || open?.pinned) return;
          keepOpen();
          setOpen({ marker, pinned: false });
        }}
        onPointerOut={event => { if (reference(event.target)) leave(); }}
        onClick={event => {
          const marker = reference(event.target);
          if (!marker) return;
          keepOpen();
          setOpen(open?.pinned && open.marker === marker ? null : { marker, pinned: true });
        }}
      >
        <Prose html={html} />
      </div>
      {open && active && (
        <div ref={panel} className="reader-note-panel" role="dialog" tabIndex={-1}
          aria-label={`Note ${open.marker.value}`} onPointerEnter={keepOpen} onPointerLeave={leave}>
          <div className="reader-note-heading">
            Note {open.marker.value}
            <button className="icon-button" type="button" aria-label="Close note" onClick={() => {
              setOpen(null);
              open.marker.focus({ preventScroll: true });
            }}><X size={16} /></button>
          </div>
          <div className="reader-content" dangerouslySetInnerHTML={{ __html: active }} />
        </div>
      )}
      <details className="reader-notes">
        <summary>Notes ({notes.size})</summary>
        <ol className={`reader-content reader-content-size-${size}`}>
          {[...notes].map(([number, body]) => (
            <li key={number} value={Number(number)} dangerouslySetInnerHTML={{ __html: body }} />
          ))}
        </ol>
      </details>
    </>
  );
}

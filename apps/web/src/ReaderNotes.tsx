import { X } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

type OpenNote = {
  marker: HTMLButtonElement;
  pinned: boolean;
  citation?: string;
  returnScroll?: number;
};

function reference(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLButtonElement>("button.reader-noteref") : null;
}

// Keep the text, loaded images and focused markers in place through size and note changes.
export const Prose = memo(function Prose({ html }: { html: string }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
});

export const ReaderNotes = memo(function ReaderNotes({ html, notes, size }: {
  html: string; notes: Map<string, string>; size: string;
}) {
  const [open, setOpen] = useState<OpenNote | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const scroll = useRef(0);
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
    box.scrollTop = open.returnScroll ?? 0;
    position();
    marker.setAttribute("aria-expanded", "true");
    if (pinned) box.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (event.target instanceof Node && !box.contains(event.target) && !reference(event.target)) setOpen(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (open.citation) {
        setOpen({ marker, pinned, returnScroll: scroll.current });
        return;
      }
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

  if (!notes.size) return (
    <div className={`reader-content reader-content-size-${size}`}>
      <Prose html={html} />
    </div>
  );
  const citations = [...notes].filter(([key]) => !key.startsWith("s")).sort(([a], [b]) => Number(a) - Number(b));
  const key = open?.citation ?? open?.marker.value;
  const active = key && notes.get(key);
  const heading = key?.startsWith("s") ? open?.marker.textContent ?? "Details" : "Note " + key;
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
          aria-label={heading} onPointerEnter={keepOpen} onPointerLeave={leave}
          onClick={event => {
            const marker = reference(event.target);
            if (!marker || !open.marker.value.startsWith("s") || !notes.has(marker.value)) return;
            scroll.current = event.currentTarget.scrollTop;
            setOpen({ marker: open.marker, pinned: true, citation: marker.value });
          }}>
          <div className="reader-note-heading">
            {open.citation && <button type="button" className="reader-note-back" onClick={() =>
              setOpen({ marker: open.marker, pinned: true, returnScroll: scroll.current })}>← Back</button>}
            {heading}
            <button className="icon-button" type="button" aria-label="Close note" onClick={() => {
              setOpen(null);
              open.marker.focus({ preventScroll: true });
            }}><X size={16} /></button>
          </div>
          <div className="reader-content" dangerouslySetInnerHTML={{ __html: active }} />
        </div>
      )}
      {citations.length > 0 && <details className="reader-notes">
        <summary>Notes ({citations.length})</summary>
        <ol className={`reader-content reader-content-size-${size}`}>
          {citations.map(([number, body]) => (
            <li key={number} value={Number(number)} dangerouslySetInnerHTML={{ __html: body }} />
          ))}
        </ol>
      </details>}
    </>
  );
});

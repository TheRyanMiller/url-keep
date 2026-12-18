import { ArrowUp, Bookmark, Check } from "lucide-react";
import type { ReactNode } from "react";
import { Dialog } from "./ui";

export type SectionLink = {
  id: string;
  title: string;
  number?: number;
  nested?: boolean;
  saved?: boolean;
};

// Measure on open, without following every scroll through a long article or thread.
// An empty ID denotes the start, before the first heading or post.
export function currentSection(nodes: NodeListOf<HTMLElement>) {
  if (!window.scrollY) return "";
  const top = document.querySelector(".reader-page-header")?.getBoundingClientRect().bottom ?? 0;
  const end = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
  let current = "";
  for (const node of nodes) {
    if (!end && node.getBoundingClientRect().top > top + 40) break;
    current = node.dataset.section ?? node.id;
  }
  return current;
}

export function ContentsDialog({ title, links, current, onJump, onClose, children }: {
  title: string;
  links: SectionLink[];
  current: string;
  onJump: (id: string) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  function item({ id, title, number, nested, saved }: SectionLink) {
    const selected = id === current;
    return (
      <button key={id} type="button" onClick={() => onJump(id)}
        data-autofocus={selected || undefined} data-subsection={nested || undefined}
        aria-current={selected ? "location" : undefined}>
        {!id && <ArrowUp aria-hidden size={16} />}
        {number !== undefined && <small aria-hidden>{String(number).padStart(2, "0")}</small>}
        <span dir="auto">{title}</span>
        {saved && <Bookmark role="img" aria-label="Saved post" size={15} fill="currentColor" />}
        {selected && <Check aria-hidden size={16} />}
      </button>
    );
  }

  return (
    <Dialog className="contents-dialog" title={title} onClose={onClose}>
      <nav aria-label={title}>
        {item({ id: "", title: "Start" })}
        {children}
        {links.map(item)}
      </nav>
    </Dialog>
  );
}

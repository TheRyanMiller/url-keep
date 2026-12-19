import { CircleAlert, Copy } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "../toast";
import { copyToClipboard } from "../ui";
import type { AudioProblem } from "./problems";

export function AudioFeedback({ problem }: { problem: AudioProblem }) {
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = region.current?.getBoundingClientRect();
    if (box && (box.bottom < 0 || box.top > window.innerHeight)) toast.error(problem.title);
  }, [problem]);

  function copy() {
    const text = ["URL Keep · Web", problem.date, problem.title, problem.message, problem.code].join("\n");
    void copyToClipboard(text).then(
      () => toast("Audio details copied"),
      () => toast.error("Couldn’t copy details. Select the error code to copy it."),
    );
  }

  return (
    <div className="audio-feedback" ref={region}>
      <div role="status">
        <strong><CircleAlert aria-hidden="true" size={16} />{problem.title}</strong>
        <div>{problem.message}</div>
      </div>
      <div className="audio-details">
        <code>{problem.code}</code>
        <button type="button" data-haptic="light" onClick={copy}>
          <Copy aria-hidden="true" size={14} />Copy details
        </button>
      </div>
    </div>
  );
}

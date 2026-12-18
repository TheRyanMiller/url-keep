import { CircleAlert, CircleCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { haptic } from "./haptics";

type Message = { id: number; text: string; tone: "success" | "error"; duration: number };
let nextId = 0;

function show(text: string, tone: Message["tone"]) {
  haptic(tone);
  const detail = { id: nextId++, text, tone, duration: tone === "error" ? 4800 : 2600 };
  window.dispatchEvent(new CustomEvent<Message>("url-keep:toast", { detail }));
}

export function toast(text: string) {
  show(text, "success");
}

toast.error = (text: string) => show(text, "error");

export function Toaster() {
  const [message, setMessage] = useState<Message | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    function receive(event: Event) {
      setLeaving(false);
      setMessage((event as CustomEvent<Message>).detail);
    }
    window.addEventListener("url-keep:toast", receive);
    return () => window.removeEventListener("url-keep:toast", receive);
  }, []);

  useEffect(() => {
    if (!message) return;
    const leave = window.setTimeout(() => setLeaving(true), message.duration);
    const remove = window.setTimeout(() => setMessage(null), message.duration + 140);
    return () => {
      window.clearTimeout(leave);
      window.clearTimeout(remove);
    };
  }, [message]);

  return (
    <div className="toast-region" role="status">
      {message && (
        <div className="toast" data-tone={message.tone} data-leaving={leaving || undefined} key={message.id}>
          {message.tone === "error" ? <CircleAlert aria-hidden size={18} /> : <CircleCheck aria-hidden size={18} />}
          {message.text}
        </div>
      )}
    </div>
  );
}

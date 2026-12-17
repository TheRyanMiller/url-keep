import { vi } from "vitest";

/**
 * A stand-in for the browser's media element, which jsdom leaves unimplemented. Tests steer
 * `time`, `duration` and `refuse`, and send the element the events a real one would.
 */
export function fakeMedia() {
  const media = {
    time: 0,
    duration: Number.NaN,
    paused: true,
    // A play() the browser turns down, as it does without a tap.
    refuse: null as DOMException | null,
    element: null as HTMLMediaElement | null,
    send(type: string) {
      media.element?.dispatchEvent(new Event(type));
    },
    // Lets the recording advance to a moment, as playback would.
    advance(seconds: number) {
      media.time = seconds;
      media.send("timeupdate");
    },
  };
  const prototype = HTMLMediaElement.prototype;
  Object.defineProperty(prototype, "currentTime", {
    configurable: true,
    get: () => media.time,
    set(this: HTMLMediaElement, value: number) {
      media.time = value;
      this.dispatchEvent(new Event("seeked"));
    },
  });
  Object.defineProperty(prototype, "paused", { configurable: true, get: () => media.paused });
  Object.defineProperty(prototype, "duration", { configurable: true, get: () => media.duration });
  vi.spyOn(prototype, "play").mockImplementation(function play(this: HTMLMediaElement) {
    media.element = this;
    if (media.refuse) return Promise.reject(media.refuse);
    media.paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  vi.spyOn(prototype, "pause").mockImplementation(function pause(this: HTMLMediaElement) {
    media.element = this;
    if (media.paused) return;
    media.paused = true;
    this.dispatchEvent(new Event("pause"));
  });
  vi.spyOn(prototype, "load").mockImplementation(function load(this: HTMLMediaElement) {
    media.element = this;
  });
  Object.assign(URL, {
    createObjectURL: vi.fn(() => "blob:verified-audio"),
    revokeObjectURL: vi.fn(),
  });
  return media;
}

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { onDemand } from "./on-demand";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shares a pending import and renders it immediately on subsequent visits", async () => {
  const Page = ({ label }: { label: string }) => <div>{label}</div>;
  let finish!: (component: typeof Page) => void;
  const load = vi.fn(() => new Promise<typeof Page>(resolve => { finish = resolve; }));
  const View = onDemand(load);
  const first = render(<View label="Left early" />);
  first.unmount();
  const second = render(<View label="Second visit" />);
  expect(load).toHaveBeenCalledOnce();
  await act(async () => finish(Page));
  expect(screen.getByText("Second visit")).toBeDefined();
  second.unmount();
  render(<View label="Already installed" />);
  expect(screen.getByText("Already installed")).toBeDefined();
  expect(load).toHaveBeenCalledOnce();
});

it("keeps navigation available after a cache miss and retries on reconnect", async () => {
  const connection = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const load = vi.fn(async () => () => <p>Available</p>).mockRejectedValueOnce(new Error("Offline"));
  const View = onDemand(load);
  render(<MemoryRouter><View /></MemoryRouter>);
  expect(await screen.findByRole("link", { name: "back to library" })).toBeDefined();
  connection.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  expect(await screen.findByText("Available")).toBeDefined();
  expect(load).toHaveBeenCalledTimes(2);
});

it("recovers when the online event arrives before a failed offline import settles", async () => {
  const connection = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  let fail!: (error: Error) => void;
  const load = vi.fn(async () => () => <p>Restored</p>)
    .mockImplementationOnce(() => new Promise<never>((_, reject) => { fail = reject; }));
  const View = onDemand(load);
  render(<MemoryRouter><View /></MemoryRouter>);
  connection.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await act(async () => fail(new Error("Offline")));
  expect(await screen.findByText("Restored")).toBeDefined();
  expect(load).toHaveBeenCalledTimes(2);
});

it("allows retry of an optional control without losing the article", async () => {
  const load = vi.fn(async () => () => <p>Listen</p>).mockRejectedValueOnce(new Error("Unavailable"));
  const Control = onDemand(load, { inline: true });
  render(<><article>Local text</article><Control /></>);
  const article = screen.getByText("Local text");
  fireEvent.click(await screen.findByRole("button", { name: "retry" }));
  expect(await screen.findByText("Listen")).toBeDefined();
  expect(screen.getByText("Local text")).toBe(article);
});

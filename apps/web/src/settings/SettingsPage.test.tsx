// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { Videos } from "../video/context";
import { SettingsPage } from "./SettingsPage";

const client = {
  listTokens: vi.fn(),
  createToken: vi.fn(),
  revokeToken: vi.fn(),
  issueCode: vi.fn(),
};
const setFull = vi.fn();
const persist = vi.fn();
const worker = Object.assign(new EventTarget(), { controller: null as object | null });

vi.mock("../session", () => ({
  useAuth: () => ({ client, user: { owner: true }, instance: { capabilities: {} } }),
  useOffline: () => ({ online: true, full: false, setFull, coverage: { stored: 20, total: 96 } }),
}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  worker.controller = null;
  vi.stubGlobal("navigator", { serviceWorker: worker, storage: { persist } });
  render(
    <MemoryRouter>
      <Videos><SettingsPage /></Videos>
    </MemoryRouter>,
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("shows the actual offline count without suggesting that limited downloads failed", () => {
  expect(screen.getByText("20 of 96 items on this device")).toBeVisible();
  expect(screen.queryByText(/retry downloads/)).toBeNull();
});

it("warns until the browser has installed the app even when articles have already downloaded", () => {
  expect(screen.getByText(/Offline launch isn’t ready/)).toBeVisible();
  worker.controller = {};
  act(() => { worker.dispatchEvent(new Event("controllerchange")); });
  expect(screen.queryByText(/Offline launch isn’t ready/)).toBeNull();
});

it("only requests persistent storage on a full download and continues if permission is unavailable", () => {
  expect(persist).not.toHaveBeenCalled();
  persist.mockRejectedValueOnce(new Error("Blocked"));
  fireEvent.click(screen.getByLabelText("download the entire library"));
  expect(persist).toHaveBeenCalledOnce();
  expect(setFull).toHaveBeenCalledWith(true);
});

it("keeps the recipient and purpose fixed until the one-time code arrives", async () => {
  client.issueCode.mockResolvedValue({ code: "example", expires_at: "2026-11-01T00:00:00Z" });
  const recipient = screen.getByLabelText("member email");
  fireEvent.change(recipient, { target: { value: "member@example.test" } });
  fireEvent.click(screen.getByText("create code"));
  expect(recipient).toBeDisabled();
  expect(screen.getByText("reset password")).toBeDisabled();
  expect(await screen.findByText("example")).toBeVisible();
  fireEvent.change(recipient, { target: { value: "other@example.test" } });
  expect(screen.queryByText("example")).toBeNull();
});

it("keeps a newly issued token when revoking a different one and hides it on close", async () => {
  const old = { id: "old", name: "other", kind: "save", expires_at: "2026-11-01T00:00:00Z" };
  client.listTokens.mockResolvedValue({ items: [old] });
  client.createToken.mockResolvedValue({
    token: "test value",
    item: { ...old, id: "new", name: "new" },
  });
  client.revokeToken.mockResolvedValue(undefined);
  expect(client.listTokens).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("manage tokens"));
  fireEvent.change(await screen.findByLabelText("token name"), { target: { value: "new" } });
  fireEvent.click(screen.getByText("create token"));
  expect(await screen.findByText("test value")).toBeVisible();
  fireEvent.click(screen.getByLabelText("revoke other"));
  fireEvent.click(screen.getByLabelText("confirm revoke other"));
  expect(await screen.findByText("test value")).toBeVisible();
  expect(screen.queryByLabelText("revoke other")).toBeNull();
  expect(client.revokeToken).toHaveBeenCalledWith("old");
  fireEvent.click(screen.getByText("close token manager"));
  expect(screen.queryByText("test value")).toBeNull();
});

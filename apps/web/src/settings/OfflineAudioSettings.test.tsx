// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OfflineAudioSettings } from "./OfflineAudioSettings";

vi.mock("../audio/offline-audio", () => ({
  clearOfflineAudio: vi.fn(),
  getAudioSettings: vi.fn(async () => ({
    key: "audio",
    enabled: true,
    byte_limit: 500 * 1024 * 1024,
  })),
  getOfflineAudioUsage: vi.fn(async () => ({ bytes: 0, count: 0 })),
  updateAudioSettings: vi.fn(),
}));

describe("offline audio settings", () => {
  it("keeps the explanation of requested audio behind an info tip", async () => {
    render(<OfflineAudioSettings />);
    const explanation =
      "Requested narration downloads to this device for offline listening and counts toward the storage limit below.";

    const toggle = await screen.findByRole("switch", {
      name: "keep requested audio on this device",
    });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(explanation);
    expect(screen.getByRole("combobox", { name: "storage limit" })).toHaveAccessibleDescription(
      "0 MB used · 0 files",
    );

    const about = screen.getByRole("button", { name: "About offline audio storage" });
    expect(about).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    fireEvent.click(about);
    expect(about).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("tooltip")).toHaveTextContent(explanation);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});

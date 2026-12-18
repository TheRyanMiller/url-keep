// @vitest-environment jsdom
import { expect, it } from "vitest";
import { dateGroup } from "./ui";

// Local times on purpose: the groups follow the reader's own calendar days.
const now = new Date(2026, 11, 17, 9, 30);
const at = (year: number, month: number, day: number, hour = 12) => new Date(year, month - 1, day, hour).toISOString();

it("groups saves by the reader's calendar days, then by month", () => {
  expect(dateGroup(at(2026, 12, 17, 0), now)).toBe("Today");
  expect(dateGroup(at(2026, 12, 17, 23), now)).toBe("Today");
  expect(dateGroup(at(2026, 12, 16, 23), now)).toBe("Yesterday");
  expect(dateGroup(at(2026, 12, 15), now)).toBe("This week");
  expect(dateGroup(at(2026, 12, 11), now)).toBe("This week");
  expect(dateGroup(at(2026, 12, 10), now)).toBe("December");
  expect(dateGroup(at(2026, 11, 28), now)).toBe("November");
  expect(dateGroup(at(2025, 10, 2), now)).toBe("October 2025");
});

it("keeps a save dated ahead of this device's clock under today", () => {
  expect(dateGroup(at(2026, 12, 18), now)).toBe("Today");
});

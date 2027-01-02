import { describe, expect, it } from "vitest";

import { newsletterWeekKey } from "@/lib/newsletter/week";

describe("newsletterWeekKey (NOA-224)", () => {
  it("uses ISO weeks, where the first days of January can belong to last year", () => {
    expect(newsletterWeekKey(new Date("2027-01-02T10:00:00Z"))).toBe("2026-W53");
    expect(newsletterWeekKey(new Date("2025-12-29T12:00:00Z"))).toBe("2026-W01");
    expect(newsletterWeekKey(new Date("2027-06-17T05:00:00Z"))).toBe("2027-W24");
  });

  it("follows the Africa/Mbabane calendar, not UTC", () => {
    // Sunday 21:59 UTC is still Sunday in Mbabane (UTC+2)...
    expect(newsletterWeekKey(new Date("2027-01-03T21:59:00Z"))).toBe("2026-W53");
    // ...and 22:30 UTC is already Monday there.
    expect(newsletterWeekKey(new Date("2027-01-03T22:30:00Z"))).toBe("2027-W01");
  });
});

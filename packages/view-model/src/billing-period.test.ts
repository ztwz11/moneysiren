import { describe, expect, it } from "vitest";
import { isCurrentMonthPeriod, isTodayPeriod } from "./billing-period.js";

const period = (periodStart: string, periodEnd: string) => ({ periodStart, periodEnd });
const at = (iso: string, timezone = "UTC") => ({ now: new Date(iso), timezone });

describe("isCurrentMonthPeriod", () => {
  it("keeps this month and drops earlier and later months", () => {
    const clock = at("2026-03-10T00:00:00.000Z");

    expect(isCurrentMonthPeriod(period("2026-03-01", "2026-04-01"), clock)).toBe(true);
    expect(isCurrentMonthPeriod(period("2026-03-09", "2026-03-10"), clock)).toBe(true);
    expect(isCurrentMonthPeriod(period("2026-02-01", "2026-03-01"), clock)).toBe(false);
    expect(isCurrentMonthPeriod(period("2025-03-01", "2025-04-01"), clock)).toBe(false);
    expect(isCurrentMonthPeriod(period("2026-04-01", "2026-05-01"), clock)).toBe(false);
  });

  it("keeps a mid-month billing cycle while it covers today", () => {
    const cycle = period("2026-02-15", "2026-03-15");

    expect(isCurrentMonthPeriod(cycle, at("2026-03-14T00:00:00.000Z"))).toBe(true);
    expect(isCurrentMonthPeriod(cycle, at("2026-03-15T00:00:00.000Z"))).toBe(false);
  });

  it("switches month at local midnight and accepts ISO timestamps", () => {
    const december = period("2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z");
    const now = "2026-12-31T16:00:00.000Z";

    expect(isCurrentMonthPeriod(december, at(now, "UTC"))).toBe(true);
    expect(isCurrentMonthPeriod(december, at(now, "Asia/Seoul"))).toBe(false);
  });
});

describe("isTodayPeriod", () => {
  it("accepts only today's day-sized bucket", () => {
    const clock = at("2026-03-31T12:00:00.000Z");

    expect(isTodayPeriod(period("2026-03-31", "2026-04-01"), clock)).toBe(true);
    expect(isTodayPeriod(period("2026-03-30", "2026-03-31"), clock)).toBe(false);
    expect(isTodayPeriod(period("2026-03-01", "2026-04-01"), at("2026-03-01T12:00:00.000Z"))).toBe(false);
  });
});

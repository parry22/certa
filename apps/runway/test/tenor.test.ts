import { describe, expect, it } from "vitest";
import {
  DAY,
  HOUR,
  describeTenor,
  tenorPresets,
  weekendBridgeSeconds,
  zonedToUtc,
} from "../lib/tenor";

describe("zonedToUtc", () => {
  it("handles winter and summer time in Paris", () => {
    expect(new Date(zonedToUtc(2026, 12, 7, 8, "Europe/Paris")).toISOString()).toBe(
      "2026-12-07T07:00:00.000Z",
    );
    expect(new Date(zonedToUtc(2027, 6, 7, 8, "Europe/Paris")).toISOString()).toBe(
      "2027-06-07T06:00:00.000Z",
    );
  });
  it("rolls days past month end", () => {
    expect(new Date(zonedToUtc(2026, 12, 32, 8, "Europe/Paris")).toISOString()).toBe(
      "2027-01-01T07:00:00.000Z",
    );
  });
});

describe("weekendBridgeSeconds", () => {
  it("runs from Friday close to Monday 08:00 CET", () => {
    // Friday 4 Dec 2026, 22:00 UTC (17:00 New York) → Monday 7 Dec 07:00 UTC: 57 hours.
    expect(weekendBridgeSeconds(new Date("2026-12-04T22:00:00Z"))).toBe(57 * HOUR);
  });
  it("rounds part hours up", () => {
    expect(weekendBridgeSeconds(new Date("2026-12-04T22:30:00Z"))).toBe(57 * HOUR);
    expect(weekendBridgeSeconds(new Date("2026-12-06T23:59:00Z"))).toBe(8 * HOUR);
  });
  it("caps at 72 hours early in the week", () => {
    expect(weekendBridgeSeconds(new Date("2026-12-02T09:00:00Z"))).toBe(72 * HOUR);
    // Monday after 08:00 CET: next Monday is a week away.
    expect(weekendBridgeSeconds(new Date("2026-12-07T07:30:00Z"))).toBe(72 * HOUR);
  });
  it("is at least one hour just before Monday open", () => {
    expect(weekendBridgeSeconds(new Date("2026-12-07T06:59:00Z"))).toBe(HOUR);
  });
});

describe("presets", () => {
  it("offers 1h to 365 days with the bridge computed from now", () => {
    const p = tenorPresets(new Date("2026-12-04T22:00:00Z"));
    expect(p.map((x) => x.id)).toEqual([
      "1h",
      "24h",
      "48h",
      "72h",
      "weekend",
      "7d",
      "30d",
      "60d",
      "90d",
      "180d",
      "365d",
    ]);
    expect(p.find((x) => x.id === "weekend")!.label).toBe("Weekend bridge · 57h");
    expect(p.at(-1)!.seconds).toBe(365 * DAY);
  });
  it("describes tenors", () => {
    expect(describeTenor(HOUR)).toBe("1 hour");
    expect(describeTenor(72 * HOUR)).toBe("72 hours");
    expect(describeTenor(30 * DAY)).toBe("30 days");
    expect(describeTenor(4 * DAY + 3 * HOUR)).toBe("4 days 3 hours");
    expect(describeTenor(90 * 60)).toBe("2 hours");
  });
});

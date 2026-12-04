import { describe, expect, it } from "vitest";
import { closeOf, marketState, nextTradingDay, sessionAt } from "./market-hours.js";
import { earningsSchedule, maturityOn } from "./schedule.js";

const at = (iso: string) => Date.parse(iso);

describe("sessionAt", () => {
  it.each([
    ["2026-12-04T15:00:00Z", "regular"], // Fri 10:00 EST
    ["2026-12-04T12:00:00Z", "extended"], // Fri 07:00
    ["2026-12-04T23:00:00Z", "extended"], // Fri 18:00
    ["2026-12-05T02:00:00Z", "closed"], // Fri 21:00, weekend ahead
    ["2026-12-06T15:00:00Z", "closed"], // Sun 10:00
    ["2026-12-07T02:00:00Z", "overnight"], // Sun 21:00 before Monday
    ["2026-12-08T07:00:00Z", "overnight"], // Tue 02:00
    ["2026-12-25T15:00:00Z", "closed"], // Christmas
    ["2026-12-25T02:00:00Z", "closed"], // Thu 21:00 before Christmas
    ["2027-07-06T14:00:00Z", "regular"], // Tue 10:00 EDT
  ])("%s is %s", (iso, session) => {
    expect(sessionAt(at(iso))).toBe(session);
  });

  it("widens the spread and cuts the size when the market is closed", () => {
    const s = marketState(at("2026-12-06T15:00:00Z"));
    expect(s.spreadBps).toBeGreaterThan(marketState(at("2026-12-04T15:00:00Z")).spreadBps);
    expect(s.sizeFactor).toBeLessThan(1);
  });
});

describe("schedule", () => {
  it("matures at the 16:00 New York close, in winter and summer", () => {
    expect(new Date(closeOf("2026-12-04")).toISOString()).toBe("2026-12-04T21:00:00.000Z");
    expect(new Date(closeOf("2027-07-06")).toISOString()).toBe("2027-07-06T20:00:00.000Z");
    expect(maturityOn("2026-12-04")).toBe(at("2026-12-04T21:00:00Z") / 1000);
  });

  it("refuses weekends and holidays", () => {
    expect(() => maturityOn("2026-12-05")).toThrow(/not a US trading day/);
    expect(() => maturityOn("2026-12-25")).toThrow(/not a US trading day/);
    expect(() => maturityOn("2026/12/04")).toThrow(/Dates look like/);
  });

  it("skips weekends and holidays to the next trading day", () => {
    expect(nextTradingDay("2026-12-04")).toBe("2026-12-07");
    expect(nextTradingDay("2026-12-24")).toBe("2026-12-28");
  });

  it("spans an earnings release and the first close after it", () => {
    const after = earningsSchedule("2027-01-28", "after-close");
    expect(new Date(after.eventTime * 1000).toISOString()).toBe("2027-01-28T21:30:00.000Z");
    expect(new Date(after.maturity * 1000).toISOString()).toBe("2027-01-29T21:00:00.000Z");
    const before = earningsSchedule("2027-01-28", "before-open");
    expect(before.eventTime).toBeLessThan(before.maturity);
    expect(new Date(before.maturity * 1000).toISOString()).toBe("2027-01-28T21:00:00.000Z");
  });
});

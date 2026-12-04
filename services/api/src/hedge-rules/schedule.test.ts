import { describe, expect, it } from "vitest";
import {
  MAX_CATCH_UP,
  cadenceProblem,
  dueSlots,
  fireAt,
  firstSlot,
  slotAfter,
  type Cadence,
} from "./schedule.js";

const at = (iso: string) => new Date(iso);
const iso = (d: Date) => d.toISOString();

describe("hedge rule schedule", () => {
  it("puts a monthly payment on day N, or the last day of a shorter month", () => {
    const c: Cadence = { type: "monthly", dayOfMonth: 31, hourUtc: 9 };
    expect(iso(slotAfter(c, at("2027-01-31T09:00:00Z")))).toBe("2027-02-28T09:00:00.000Z");
    expect(iso(slotAfter(c, at("2027-02-28T09:00:00Z")))).toBe("2027-03-31T09:00:00.000Z");
    expect(iso(slotAfter(c, at("2028-02-01T00:00:00Z")))).toBe("2028-02-29T09:00:00.000Z");
    expect(iso(slotAfter(c, at("2027-12-31T10:00:00Z")))).toBe("2028-01-31T09:00:00.000Z");
    const d25: Cadence = { type: "monthly", dayOfMonth: 25, hourUtc: 9 };
    expect(iso(slotAfter(d25, at("2027-01-25T08:59:59Z")))).toBe("2027-01-25T09:00:00.000Z");
  });

  it("puts a weekly payment on its ISO weekday, strictly after", () => {
    // 2027-01-04 is a Monday.
    const fri: Cadence = { type: "weekly", dayOfWeek: 5, hourUtc: 16 };
    expect(iso(slotAfter(fri, at("2027-01-04T00:00:00Z")))).toBe("2027-01-08T16:00:00.000Z");
    expect(iso(slotAfter(fri, at("2027-01-08T16:00:00Z")))).toBe("2027-01-15T16:00:00.000Z");
    const sun: Cadence = { type: "weekly", dayOfWeek: 7, hourUtc: 0 };
    expect(iso(slotAfter(sun, at("2027-01-04T00:00:00Z")))).toBe("2027-01-10T00:00:00.000Z");
  });

  it("aligns minute cadences to the clock", () => {
    const c: Cadence = { type: "minutes", everyMinutes: 5 };
    expect(iso(slotAfter(c, at("2027-01-04T10:02:30Z")))).toBe("2027-01-04T10:05:00.000Z");
    expect(iso(slotAfter(c, at("2027-01-04T10:05:00Z")))).toBe("2027-01-04T10:10:00.000Z");
  });

  it("starts a new rule with the first payment whose run is after now", () => {
    const c: Cadence = { type: "monthly", dayOfMonth: 25, hourUtc: 9 };
    const now = at("2027-01-10T00:00:00Z");
    const tenor = 30 * 86_400;
    const s = firstSlot(c, tenor, now);
    // The 25 January payment's run would have been due on 26 December: too late.
    expect(iso(s)).toBe("2027-02-25T09:00:00.000Z");
    expect(fireAt(s, tenor) > now).toBe(true);
    const m: Cadence = { type: "minutes", everyMinutes: 1 };
    const exact = at("2027-01-04T10:00:00Z");
    expect(fireAt(firstSlot(m, 3_600, exact), 3_600) > exact).toBe(true);
  });

  it("runs the newest due payment and lists the missed ones before it", () => {
    const c: Cadence = { type: "minutes", everyMinutes: 1 };
    const tenor = 3_600;
    const next = at("2027-01-04T11:00:00Z");
    expect(dueSlots(c, tenor, next, at("2027-01-04T09:59:59Z")).run).toBeNull();
    const one = dueSlots(c, tenor, next, at("2027-01-04T10:00:30Z"));
    expect(one).toMatchObject({ missed: [], skipped: 0 });
    expect(iso(one.run!)).toBe("2027-01-04T11:00:00.000Z");
    expect(iso(one.next)).toBe("2027-01-04T11:01:00.000Z");
    const late = dueSlots(c, tenor, next, at("2027-01-04T10:03:10Z"));
    expect(iso(late.run!)).toBe("2027-01-04T11:03:00.000Z");
    expect(late.missed.map(iso)).toEqual([
      "2027-01-04T11:00:00.000Z",
      "2027-01-04T11:01:00.000Z",
      "2027-01-04T11:02:00.000Z",
    ]);
    // A long outage keeps only the newest missed payments.
    const long = dueSlots(c, tenor, next, at("2027-01-04T12:00:00Z"));
    expect(long.missed).toHaveLength(MAX_CATCH_UP);
    // Due: 11:00 to 13:00 (121 payments); one runs, 12 are listed, the rest only counted.
    expect(long.skipped).toBe(120 - MAX_CATCH_UP);
    expect(iso(long.run!)).toBe("2027-01-04T13:00:00.000Z");
  });

  it("explains a bad cadence", () => {
    expect(cadenceProblem({ type: "monthly", dayOfMonth: 0, hourUtc: 9 })?.field).toBe(
      "cadence.dayOfMonth",
    );
    expect(cadenceProblem({ type: "weekly", dayOfWeek: 3, hourUtc: 24 })?.field).toBe(
      "cadence.hourUtc",
    );
    expect(cadenceProblem({ type: "minutes", everyMinutes: 0 })?.field).toBe(
      "cadence.everyMinutes",
    );
    expect(cadenceProblem({ type: "minutes", everyMinutes: 1 })).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import {
  checkDrawdown,
  drawnPercent,
  isWindowChoice,
  usdcInput,
  windowPhase,
  windowStartFor,
} from "../lib/window";

const NOW = Date.parse("2026-12-04T10:00:00Z");
const DAY = 86_400_000;

describe("windowStartFor", () => {
  it("is null for a regular lock", () => {
    expect(windowStartFor("none", NOW, NOW + 30 * DAY)).toEqual({ windowStart: null, error: null });
  });
  it("opens now, halfway, or a week before maturity", () => {
    expect(windowStartFor("now", NOW, NOW + 30 * DAY).windowStart).toBe(
      new Date(NOW).toISOString(),
    );
    expect(windowStartFor("half", NOW, NOW + 30 * DAY).windowStart).toBe(
      new Date(NOW + 15 * DAY).toISOString(),
    );
    expect(windowStartFor("last_week", NOW, NOW + 30 * DAY).windowStart).toBe(
      new Date(NOW + 23 * DAY).toISOString(),
    );
  });
  it("refuses a last-week window on a lock of a week or less, and a past maturity", () => {
    expect(windowStartFor("last_week", NOW, NOW + 7 * DAY).error).toMatch(/shorter than a week/);
    expect(windowStartFor("now", NOW, NOW - 1).error).toMatch(/future/);
  });
  it("knows its choices", () => {
    expect(isWindowChoice("half")).toBe(true);
    expect(isWindowChoice("later")).toBe(false);
  });
});

describe("windowPhase", () => {
  const ws = new Date(NOW + DAY).toISOString();
  const m = new Date(NOW + 2 * DAY).toISOString();
  it("is before, open, then closed at maturity", () => {
    expect(windowPhase(ws, m, NOW)).toBe("before");
    expect(windowPhase(ws, m, NOW + DAY)).toBe("open");
    expect(windowPhase(ws, m, NOW + 2 * DAY - 1)).toBe("open");
    expect(windowPhase(ws, m, NOW + 2 * DAY)).toBe("closed");
  });
});

describe("checkDrawdown", () => {
  it("parses USDC and checks it against what is left", () => {
    expect(checkDrawdown("2,500", "10000000000")).toEqual({ ok: true, minor: 2_500_000_000n });
    expect(checkDrawdown("10000", "10000000000")).toEqual({ ok: true, minor: 10_000_000_000n });
    expect(checkDrawdown("10000.01", "10000000000")).toMatchObject({ ok: false });
    expect(checkDrawdown("0", "1")).toMatchObject({ ok: false, message: /more than zero/ });
    expect(checkDrawdown("abc", "1")).toMatchObject({ ok: false, message: /Enter USDC/ });
  });
});

describe("drawnPercent", () => {
  it("rounds down and copes with nothing left", () => {
    expect(drawnPercent("250000000", "750000000")).toBe(25);
    expect(drawnPercent("1", "2")).toBe(33);
    expect(drawnPercent("0", "0")).toBe(0);
    expect(drawnPercent("5", "0")).toBe(100);
  });
});

describe("usdcInput", () => {
  it("writes minor units back as an exact amount", () => {
    expect(usdcInput("2500500000")).toBe("2500.5");
    expect(usdcInput("1")).toBe("0.000001");
    expect(usdcInput("7000000")).toBe("7");
    expect(checkDrawdown(usdcInput("123456789"), "123456789")).toEqual({
      ok: true,
      minor: 123_456_789n,
    });
  });
});

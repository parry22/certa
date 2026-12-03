import { describe, expect, it } from "vitest";
import { formatMoney, parseMoney } from "@certa/money";
import { HUNDRED_K, monthlyValueOf, swingData, swingOf } from "./market";
import { dayLabel, swingChart, type SwingData } from "./swing-chart";

const rate = (s: string) =>
  (BigInt(s.replace(".", "")) * 10n ** 18n) / 10n ** BigInt(s.split(".")[1]!.length);

const data: SwingData = {
  source: "ECB",
  sourceUrl: "https://ecb.example.test",
  months: [
    { label: "Jan 2026", rateScaled: rate("0.90").toString() },
    { label: "Feb 2026", rateScaled: rate("0.80").toString() },
    { label: "Mar 2026", rateScaled: rate("0.85").toString() },
  ],
  high: { date: "2026-01-14", rateScaled: rate("0.92").toString() },
  low: { date: "2026-02-03", rateScaled: rate("0.79").toString() },
};

describe("swing chart (W5)", () => {
  it("values the chosen amount at each month-end rate, in exact minor units", () => {
    const c = swingChart(parseMoney("1000", "USDC"), data, { width: 600, height: 120, pad: 10 });
    expect(c.points.map((p) => formatMoney(p.eurc))).toEqual(["€900.00", "€800.00", "€850.00"]);
    expect(c.monthHigh.label).toBe("Jan 2026");
    expect(c.monthLow.label).toBe("Feb 2026");
    // Highest month at the top, lowest at the bottom, evenly spaced.
    expect(c.points.map((p) => [p.x, p.y])).toEqual([
      [0, 10],
      [300, 110],
      [600, 60],
    ]);
    expect(c.line).toBe("M 0 10 L 300 110 L 600 60");
    expect(c.area).toBe("M 0 10 L 300 110 L 600 60 L 600 120 L 0 120 Z");
  });

  it("states the real swing between the best and worst day for the chosen amount", () => {
    const c = swingChart(parseMoney("25000", "USDC"), data);
    expect(formatMoney(c.dayHigh.eurc)).toBe("€23,000.00");
    expect(formatMoney(c.dayLow.eurc)).toBe("€19,750.00");
    expect(formatMoney(c.swing)).toBe("€3,250.00");
    expect(c.swing.minor).toBe(3_250_000_000n);
  });

  it("draws a flat line when every month is the same", () => {
    const flat = {
      ...data,
      months: data.months.map((m) => ({ ...m, rateScaled: data.months[0]!.rateScaled })),
    };
    const c = swingChart(parseMoney("1", "USDC"), flat, { width: 100, height: 50, pad: 5 });
    expect(new Set(c.points.map((p) => p.y))).toEqual(new Set([25]));
  });

  it("reads the committed ECB snapshot: 12 months of month-end rates and the daily swing", () => {
    const d = swingData();
    expect(d.source).toMatch(/^ECB/);
    expect(d.months.length).toBeGreaterThanOrEqual(12);
    const c = swingChart(HUNDRED_K, d);
    // Same figures as the page's annual swing and as monthlyValueOf.
    expect(c.swing).toEqual(swingOf(HUNDRED_K).swing);
    expect(c.points.map((p) => p.eurc)).toEqual(monthlyValueOf(HUNDRED_K).map((m) => m.eurc));
  });

  it("labels days", () => {
    expect(dayLabel("2026-03-14")).toBe("14 Mar 2026");
  });
});

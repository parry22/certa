import { parseMoney } from "@certa/money";
import { describe, expect, it } from "vitest";
import {
  chartGeometry,
  hedgeView,
  nearestIndex,
  parseCandles,
  parseTicker,
  priceString,
  rangeOf,
  withTick,
  type PricePoint,
} from "./live-market";

const usdc = (s: string) => parseMoney(s, "USDC");
const box = { width: 600, height: 300, top: 10, right: 80, bottom: 20, left: 0 };

describe("priceString", () => {
  it("keeps plain decimals and numbers, rejects broken prices", () => {
    expect(priceString("1.0809")).toBe("1.0809");
    expect(priceString(1.081)).toBe("1.081");
    expect(priceString(1)).toBe("1");
    expect(priceString("1e3")).toBeNull();
    expect(priceString(7)).toBeNull();
    expect(priceString(Number.NaN)).toBeNull();
    expect(priceString(null)).toBeNull();
  });
});

describe("parseCandles", () => {
  it("orders oldest first, keeps closes inside the window, skips bad rows", () => {
    const body = [
      [3_000, 1.07, 1.09, 1.08, 1.082, 10],
      [2_000, 1.07, 1.09, 1.08, 1.081, 10],
      ["x", 1, 1, 1, 1, 1],
      [1_000, 1.07, 1.09, 1.08, 9, 10],
      [100, 1.07, 1.09, 1.08, 1.079, 10],
    ];
    expect(parseCandles(body, 1_000_000)).toEqual([
      { t: 2_000_000, price: "1.081" },
      { t: 3_000_000, price: "1.082" },
    ]);
    expect(parseCandles({ message: "rate limited" }, 1)).toEqual([]);
  });
});

describe("parseTicker", () => {
  it("reads the last trade", () => {
    expect(parseTicker({ price: "1.0809", time: "2026-12-05T03:19:09.868Z" })).toEqual({
      t: Date.parse("2026-12-05T03:19:09.868Z"),
      price: "1.0809",
    });
    expect(parseTicker({ price: "abc", time: "2026-12-05T03:19:09Z" })).toBeNull();
    expect(parseTicker("nope")).toBeNull();
  });
});

describe("withTick", () => {
  const pts: PricePoint[] = [
    { t: 0, price: "1.08" },
    { t: 1_000, price: "1.09" },
    { t: 2_000, price: "1.10" },
  ];
  it("appends newer ticks and slides the window, keeping one point before it", () => {
    expect(withTick(pts, { t: 3_500, price: "1.11" }, 2_000).map((p) => p.t)).toEqual([
      1_000, 2_000, 3_500,
    ]);
  });
  it("ignores ticks that are not newer", () => {
    expect(withTick(pts, { t: 2_000, price: "1.2" }, 10_000)).toBe(pts);
  });
});

describe("hedgeView", () => {
  // USDC per EURC rising: each USDC buys fewer EURC, so a lock made first is ahead.
  const pts: PricePoint[] = [
    { t: 0, price: "1.00" },
    { t: 1, price: "1.25" },
    { t: 2, price: "1.60" },
  ];
  it("fixes the value at the lock and compares it with the newest", () => {
    const v = hedgeView(usdc("100"), pts, 0);
    expect(v.locked.minor).toBe(100_000_000n); // 100 EURC
    expect(v.now.minor).toBe(62_500_000n); // 100 / 1.6
    expect(v.diffMinor).toBe(37_500_000n);
    expect(v.swingMinor).toBe(37_500_000n);
  });
  it("measures the swing from the lock onwards only", () => {
    const v = hedgeView(usdc("100"), pts, 1);
    expect(v.locked.minor).toBe(80_000_000n);
    expect(v.swingMinor).toBe(17_500_000n);
  });
  it("keeps a live lock's price after its point slid out", () => {
    const v = hedgeView(usdc("100"), pts, 0, "1.25");
    expect(v.locked.minor).toBe(80_000_000n);
  });
});

describe("chartGeometry", () => {
  const pts: PricePoint[] = [
    { t: 0, price: "1.00" },
    { t: 50, price: "1.25" },
    { t: 100, price: "1.60" },
  ];
  it("spans the plot area and puts higher values higher", () => {
    const v = hedgeView(usdc("100"), pts, 0);
    const g = chartGeometry(pts, v, 0, box);
    expect(g.xy[0]!.x).toBe(0);
    expect(g.xy[2]!.x).toBe(520);
    expect(g.xy[0]!.y).toBeLessThan(g.xy[2]!.y);
    expect(g.lockY).toBeCloseTo(g.xy[0]!.y);
    expect(g.gap.startsWith("M0 ")).toBe(true);
    expect(g.ticks.length).toBeGreaterThan(0);
    for (const t of g.ticks) {
      expect(t.y).toBeGreaterThanOrEqual(box.top);
      expect(t.y).toBeLessThanOrEqual(box.height - box.bottom);
    }
  });
  it("draws a flat market mid-chart", () => {
    const flat = pts.map((p) => ({ ...p, price: "1.08" }));
    const g = chartGeometry(flat, hedgeView(usdc("100000"), flat, 0), 0, box);
    const mid = box.top + (box.height - box.top - box.bottom) / 2;
    expect(g.xy[1]!.y).toBeCloseTo(mid, 0);
  });
  it("finds the nearest point to a pixel", () => {
    expect(nearestIndex([{ x: 0 }, { x: 10 }, { x: 20 }], 13)).toBe(1);
  });
});

describe("rangeOf", () => {
  it("knows the four windows and nothing else", () => {
    expect(rangeOf("7d")?.granularity).toBe(3_600);
    expect(rangeOf("1y")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import committed from "../lib/hedge-demo.json";
import {
  HEDGE_DEMO_LABEL,
  fromCommitted,
  fromLive,
  polyline,
  shouldFetchLive,
  signedPct,
  usdc,
  yBound,
} from "../lib/hedge-demo";
import { NAV } from "../lib/site";

describe("hedge demo chart", () => {
  it("carries the owner's label, in the committed run too", () => {
    expect(HEDGE_DEMO_LABEL).toBe(
      "Simulated hedging market following the live EUR/USD price; edgeX/Hibachi are not on Arc testnet yet",
    );
    expect(committed.label).toBe(HEDGE_DEMO_LABEL);
    expect(NAV.map((n) => n.href)).toContain("/hedge-demo");
  });

  it("shows the committed run: four passing scenarios, lock and hedge mirroring, net flat", () => {
    const d = fromCommitted(committed);
    expect(d.source).toBe("committed");
    expect(d.scenarios.map((s) => s.name)).toEqual([
      "eur_up_10",
      "eur_down_10",
      "flat",
      "shock_up_20",
    ]);
    expect(d.allPass).toBe(true);
    for (const s of d.scenarios) {
      expect(s.pass).toBe(true);
      expect(Math.abs(s.deviationBps!)).toBeLessThanOrEqual(5);
      expect(s.points[0]!.x).toBe(0);
      expect(s.points.at(-1)!.x).toBe(1);
      for (const p of s.points) {
        // The net never strays far from the margin (well under 1% of the notional).
        expect(Math.abs(p.net)).toBeLessThan(1);
        expect(Math.abs(p.lock + p.hedge)).toBeLessThan(1);
      }
    }
    const up = d.scenarios[0]!.points.at(-1)!;
    expect(up.lock).toBeLessThan(-9);
    expect(up.hedge).toBeGreaterThan(9);
  });

  it("uses the sandbox's newest fully settled demo run, and nothing else", () => {
    const N = 1_000_000;
    const lock = (scenario: string, run: string, over: Record<string, unknown> = {}) => ({
      lockId: "00000000-0000-4000-8000-000000000001",
      reference: `hedge-demo:${scenario}:${run}`,
      side: "sell_base",
      usdcNotional: String(N),
      eurcAmount: "924000",
      fee: "3000",
      entryRate: "0.925",
      entryMid: "0.925",
      markMid: "0.84090909",
      basis: "settled",
      lockPnl: "-98864",
      hedgePnl: "100000",
      venueFees: "-400",
      funding: "0",
      net: "3736",
      pricedMargin: { total: "3290" },
      deviationBps: 4.46,
      pass: true,
      openedAt: "2026-12-04T10:00:00.000Z",
      closedAt: "2026-12-04T10:05:00.000Z",
      ...over,
    });
    expect(fromLive({ locks: [] })).toBeNull();
    expect(fromLive({ locks: [lock("eur_up_10", "b", { basis: "mark" })] })).toBeNull();
    // Someone else's lock reference, or a scenario the chart does not know: left out.
    expect(fromLive({ locks: [lock("other", "c"), { reference: "payroll" }] })).toBeNull();
    const d = fromLive({
      toleranceBps: 5,
      locks: [
        lock("eur_up_10", "20261204T100000"),
        lock("flat", "20261204T100000", { markMid: "0.925", lockPnl: "-1000", hedgePnl: "0" }),
        lock("eur_up_10", "20261204T090000", { pass: false }),
        lock("eur_down_10", "20261204T110000", { basis: "mark" }),
      ],
    })!;
    expect(d.source).toBe("live");
    expect(d.scenarios.map((s) => s.name)).toEqual(["eur_up_10", "flat"]);
    expect(d.allPass).toBe(true);
    expect(d.tenorSeconds).toBe(300);
    const up = d.scenarios[0]!;
    expect(up.eurMoveBps).toBe(1_000);
    expect(up.points).toHaveLength(13);
    expect(up.points.at(-1)).toMatchObject({ x: 1, net: expect.closeTo(0.3736, 9) });
    // Along the way the two lines mirror each other.
    const mid = up.points[6]!;
    expect(mid.lock).toBeLessThan(-4);
    expect(Math.abs(mid.lock + mid.hedge)).toBeLessThan(1);
    expect(d.scenarios[1]!.points.every((p) => p.hedge === 0 || p.x === 1)).toBe(true);
  });

  it("formats and lays out the numbers", () => {
    expect(usdc(-298_242n)).toBe("−0.2982");
    expect(usdc(9_557n)).toBe("0.0096");
    expect(usdc(-1n)).toBe("0.0000");
    expect(usdc(3_000_000n, 2)).toBe("3.00");
    expect(signedPct(10)).toBe("+10.00%");
    expect(signedPct(-0.3144)).toBe("−0.31%");
    expect(signedPct(0.0001)).toBe("0.00%");
    const d = fromCommitted(committed);
    expect(yBound(d.scenarios)).toBe(20);
    expect(polyline([{ x: 0, lock: 10, hedge: -10, net: 0 }], "lock", 100, 100, 20)).toBe(
      "0.0,25.0",
    );
  });

  it("asks the sandbox only when the request can succeed (no console error otherwise)", () => {
    const docs = { protocol: "https:", hostname: "docs.example.com" };
    const local = { protocol: "http:", hostname: "127.0.0.1" };
    // No API URL set for the build: the committed run, no request.
    expect(shouldFetchLive("http://localhost:4000", local, false)).toBe(false);
    expect(shouldFetchLive("https://api.sandbox.example.com", docs, true)).toBe(true);
    // Blocked by the browser before it leaves: mixed content, or a loopback API from elsewhere.
    expect(shouldFetchLive("http://api.sandbox.example.com", docs, true)).toBe(false);
    expect(shouldFetchLive("http://localhost:4000", { ...docs, protocol: "http:" }, true)).toBe(
      false,
    );
    expect(shouldFetchLive("http://localhost:4000", local, true)).toBe(true);
    expect(shouldFetchLive("not a url", local, true)).toBe(false);
  });
});

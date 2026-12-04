import { describe, expect, it } from "vitest";
import { decimalToWad } from "@certa/adapters";
import { engineQuote } from "../scripts/demo-quote.js";
import {
  attribute,
  hedgePnlAt,
  lockPnlAt,
  pricedMargin,
  type AttributedLock,
} from "./attribution.js";
import {
  DEMO_SCENARIOS,
  apiEntryLeg,
  apiLock,
  apiOutcome,
  reportJson,
  runMemoryScenarios,
  type ApiLockHedge,
} from "./scenario-runner.js";

const WAD = 10n ** 18n;
const USDC = 1_000_000n;
const EURUSD = decimalToWad("1.08");

describe("per-lock attribution", () => {
  // 1,000 USDC sold for EURC at 0.92 against a fair forward of 0.9205, hedge cost 2 bps priced.
  const lock: AttributedLock = {
    key: "t:1",
    side: "sell_base",
    usdcNotional: 1_000n * USDC,
    eurcAmount: 920n * USDC,
    rate: (92n * WAD) / 100n,
    fee: 3n * USDC,
    quote: {
      spot: (9205n * WAD) / 10_000n,
      forward: (9205n * WAD) / 10_000n,
      hedgeCostBps: "2",
      bufferBps: "3.43",
    },
  };

  it("prices the margin as fee + spread to the forward − priced hedge cost", () => {
    const p = pricedMargin(lock)!;
    expect(p.spread).toBe(543_183n); // 1,000 × 0.0005 / 0.9205
    expect(p.hedgeCost).toBe(200_000n);
    expect(p.total).toBe(3_000_000n + 543_183n - 200_000n);
  });

  it("marks the pool's side and the hedge slice against each other", () => {
    const up = (9205n * WAD) / 11_000n; // EUR 10% dearer
    const lockLoss = lockPnlAt(lock, up);
    const hedgeGain = hedgePnlAt(lock, lock.quote!.spot, up);
    expect(lockLoss).toBeLessThan(-90n * USDC);
    expect(hedgeGain).toBeGreaterThan(90n * USDC);
    // What is left is the spread to the forward, scaled by the move: a few basis points.
    expect(lockLoss + hedgeGain).toBe(597_501n);
  });

  it("passes inside ±0.05% of notional and fails outside it", () => {
    const leg = (rate: bigint) => ({
      rate,
      mid: rate,
      filled: lock.usdcNotional,
      fee: 200_000n,
      at: new Date(),
    });
    const good = attribute({
      lock,
      entry: leg(lock.quote!.spot),
      exit: leg(lock.quote!.spot),
      markMid: lock.quote!.spot,
      funding: 0n,
    });
    expect(good.venueFees).toBe(-400_000n);
    expect(good.pass).toBe(true);
    expect(good.toleranceMinor).toBe(500_000n);
    const bad = attribute({
      lock,
      entry: null,
      exit: null,
      markMid: (9205n * WAD) / 11_000n,
      funding: 0n,
    });
    expect(bad.pass).toBe(false);
    expect(bad.deviationBps).toBeLessThan(-900);
  });
});

describe("the hedge demo, in memory (owner's metric: the hedge visibly works)", () => {
  it("lands every scenario within ±0.05% of the priced margin", async () => {
    const report = await runMemoryScenarios({
      quote: engineQuote,
      eurUsd: EURUSD,
      source: "fixed",
      usdcNotional: 3n * USDC,
      tenorSeconds: 86_400,
      now: () => new Date("2026-12-04T00:00:00Z"),
    });
    expect(report.scenarios.map((s) => s.name)).toEqual(DEMO_SCENARIOS.map((s) => s.name));
    for (const s of report.scenarios) {
      const a = s.attribution;
      expect(a.pass, `${s.name}: deviation ${a.deviationBps} bps`).toBe(true);
      // The hedge is the lock's mirror image: the two lines cancel but for the margin.
      if (s.eurMoveBps !== 0) {
        expect(Math.sign(Number(a.lockPnl))).toBe(-Math.sign(Number(a.hedgePnl)));
        expect(a.lockPnl + a.hedgePnl).toBeLessThan(5_000n); // under 0.17% of 3 USDC
      }
      // The venue's own books agree with the attribution to the minor unit.
      expect(s.venueCheck!.venueResult).toBe(s.venueCheck!.attributed);
      expect(s.path.length).toBe(13);
      expect(s.path.at(-1)!.net).toBe(a.net);
    }
    expect(report.allPass).toBe(true);
    expect(report.label).toMatch(/Simulated hedging market/);
    expect(JSON.parse(reportJson(report)).scenarios[0].attribution.net).toMatch(/^-?\d+$/);
  });

  it("explains the gap on long tenors: the carry a spot-struck perp hedge keeps", async () => {
    // A perp hedge is struck at spot while the lock is priced at the forward. With no funding
    // at the venue (the sim's default), Certa keeps the forward points, (r_USD − r_EUR) × t:
    // 1.585% × 30/365 = 13.0 bps on a 30-day lock, less the 2 bps of the hedge's second fee.
    const report = await runMemoryScenarios({
      quote: engineQuote,
      eurUsd: EURUSD,
      source: "fixed",
      usdcNotional: 50_000n * USDC,
      tenorSeconds: 30 * 86_400,
      scenarios: [DEMO_SCENARIOS[2]!],
    });
    const flat = report.scenarios[0]!.attribution;
    const carryBps = (0.0403 - 0.02445) * (30 / 365) * 10_000;
    expect(flat.deviationBps!).toBeCloseTo(carryBps - 2, 0);
    expect(flat.pass).toBe(false);
  });
});

describe("api-mode outcomes", () => {
  const dec = (x: bigint, dp = 18) => {
    const s = 10n ** BigInt(dp);
    const q = x / 10n ** BigInt(18 - dp);
    return `${q / s}.${(q % s).toString().padStart(dp, "0")}`;
  };

  it("reads the API's report into the same outcome the memory run makes", async () => {
    const mem = await runMemoryScenarios({
      quote: engineQuote,
      eurUsd: EURUSD,
      source: "fixed",
      usdcNotional: 3n * USDC,
      tenorSeconds: 86_400,
      scenarios: [DEMO_SCENARIOS[0]!],
    });
    const s = mem.scenarios[0]!;
    const a = s.attribution;
    // As GET /v1/sandbox/hedge/report shows it.
    const view: ApiLockHedge = {
      lockId: "00000000-0000-4000-8000-000000000001",
      onchainId: "7",
      reference: "hedge-demo:eur_up_10:t",
      status: "settled",
      side: "sell_base",
      usdcNotional: a.usdcNotional.toString(),
      eurcAmount: s.lock.eurcAmount.toString(),
      rate: dec(a.rate),
      quote: {
        spot: s.lock.quotedSpot,
        forward: s.lock.forward,
        hedgeCostBps: s.lock.hedgeCostBps,
        bufferBps: s.lock.bufferBps,
      },
      openedAt: "2026-12-04T09:00:00.000Z",
      closedAt: "2026-12-05T09:00:00.000Z",
      entryRate: dec(a.entryRate!),
      entryMid: null,
      exitRate: dec(a.exitRate!),
      markMid: dec(a.markMid),
      basis: "settled",
      fee: a.fee.toString(),
      lockPnl: a.lockPnl.toString(),
      hedgePnl: a.hedgePnl.toString(),
      venueFees: a.venueFees.toString(),
      funding: a.funding.toString(),
      net: a.net.toString(),
      pricedMargin: {
        fee: a.priced!.fee.toString(),
        spread: a.priced!.spread.toString(),
        hedgeCost: a.priced!.hedgeCost.toString(),
        total: a.priced!.total.toString(),
      },
      deviation: a.deviation!.toString(),
      deviationBps: a.deviationBps,
      tolerance: a.toleranceMinor.toString(),
      pass: a.pass,
    };
    const out = apiOutcome(DEMO_SCENARIOS[0]!, view, [], 3_600);
    expect(out.attribution).toEqual({ ...a, lockKey: "7" });
    expect(out.path).toEqual([
      {
        t: 86_400,
        eurMoveBps: 1_000,
        mid: a.markMid,
        lockPnl: a.lockPnl,
        hedgePnl: a.hedgePnl,
        net: a.net,
      },
    ]);
    // The lock read back marks the same way along the path.
    expect(lockPnlAt(apiLock(view), a.markMid)).toBe(a.lockPnl);
    expect(pricedMargin(apiLock(view))).toEqual(a.priced);
    expect(apiEntryLeg({ ...view, venueFees: "-600" })).toMatchObject({
      fee: 600n,
      filled: 3n * USDC,
    });
    // Not settled yet: no verdict.
    expect(
      apiOutcome(DEMO_SCENARIOS[0]!, { ...view, basis: "mark" }, [], 3_600).attribution.pass,
    ).toBe(null);
  });
});

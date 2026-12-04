import { describe, expect, it } from "vitest";
import type { MockVenue } from "@certa/adapters";
import { parseMoney } from "@certa/money";
import { MemoryLockSource, eurcExposure, netExposure, targetHedge } from "./exposure.js";
import { Hedger, usdcGap } from "./hedger.js";
import { BOOK_KEY, allocate, dayEntries, Ledger, secondsOpen } from "./ledger.js";
import { MarginManager, MemoryMarginSource, VaultMarginSource } from "./margin.js";
import { floorDiv, lockMark, PnlTracker } from "./pnl.js";
import { Reconciler, type ChainLock } from "./reconcile.js";
import { route, routeReducingFirst } from "./router.js";
import {
  MemoryHedgeStore,
  MemoryLedgerStore,
  MemoryReconciliationStore,
  MemoryRiskEventStore,
} from "./stores.js";
import { hedgeVaultFigures } from "./snapshot.js";
import {
  FakeHedgeVault,
  HEDGE_OPTIONS,
  lock,
  MARGIN_OPTIONS,
  market,
  MID0,
  PAIR,
  USDC,
} from "./testing.js";

const T0 = new Date("2026-03-02T00:00:00.000Z");

function hedgerSetup(
  steps: string[] = [],
  venueOpts: Parameters<ReturnType<typeof market>["venue"]>[0][] = [{ name: "alpha" }],
) {
  const m = market(steps);
  const venues = venueOpts.map((o) => m.venue(o));
  const locks = new MemoryLockSource();
  const store = new MemoryHedgeStore();
  const hedger = new Hedger({ venues, locks, store, clock: m.clock, options: HEDGE_OPTIONS });
  return { ...m, venues, locks, store, hedger };
}

describe("exposure", () => {
  it("counts customer USDC sales as positive and hedges the opposite way", () => {
    const locks = [
      lock("sell_base", 100_000n, T0),
      lock("buy_base", 30_000n, T0),
      lock("sell_base", 5n, T0, { status: "settled" }),
    ];
    expect(netExposure(locks, PAIR)).toBe(70_000n * USDC);
    expect(targetHedge(70_000n * USDC)).toBe(-70_000n * USDC);
  });
});

describe("router", () => {
  it("sends more to the cheaper venue and never more than a venue's depth", () => {
    const { venues } = hedgerSetup([], [{ name: "a" }, { name: "b" }]);
    const quotes = [
      { venue: venues[0]!, mid: MID0, feeBps: 1, depth: 2_000_000n * USDC },
      { venue: venues[1]!, mid: MID0, feeBps: 3, depth: 2_000_000n * USDC },
    ];
    const plan = route(quotes, "sell", 1_000_000n * USDC, 15);
    const a = plan.find((p) => p.venue.name === "a")!.size;
    const b = plan.find((p) => p.venue.name === "b")?.size ?? 0n;
    expect(a + b).toBe(1_000_000n * USDC);
    expect(a).toBeGreaterThan(b);

    const shallow = route(
      [{ ...quotes[0]!, depth: 300_000n * USDC }],
      "sell",
      1_000_000n * USDC,
      15,
    );
    expect(shallow[0]!.size).toBe(300_000n * USDC);
  });

  it("reduces an open venue position before opening on the cheaper venue", () => {
    const { venues } = hedgerSetup([], [{ name: "a" }, { name: "b" }]);
    const quotes = [
      { venue: venues[0]!, mid: MID0, feeBps: 1, depth: 2_000_000n * USDC },
      { venue: venues[1]!, mid: MID0, feeBps: 3, depth: 2_000_000n * USDC },
    ];
    // b is short 60K: a 100K buy closes b first, then the rest goes by cost.
    const plan = routeReducingFirst(
      quotes,
      "buy",
      100_000n * USDC,
      15,
      new Map([["b", -60_000n * USDC]]),
    );
    expect(plan.find((p) => p.venue.name === "b")!.size).toBe(60_000n * USDC);
    expect(plan.find((p) => p.venue.name === "a")!.size).toBe(40_000n * USDC);
  });

  it("returns nothing when there is no venue", () => {
    expect(route([], "buy", 10n * USDC, 15)).toEqual([]);
  });
});

describe("hedger", () => {
  it("sells USDC against net customer sales, in child orders of at most $250K", async () => {
    const h = hedgerSetup();
    h.locks.upsert(lock("sell_base", 600_000n, T0));
    const r = await h.hedger.rebalance(PAIR);
    expect(r.target).toBe(-600_000n * USDC);
    expect(r.orders.map((o) => o.size)).toEqual([
      250_000n * USDC,
      250_000n * USDC,
      100_000n * USDC,
    ]);
    expect(r.orders.every((o) => o.side === "sell" && o.status === "filled")).toBe(true);
    const after = await h.hedger.state(PAIR);
    expect(after.position).toBe(-600_000n * USDC);
    // Sized on the EURC leg: the fills' slippage leaves it a little short, well inside the
    // threshold, so nothing more trades.
    expect(after.gap).toBeLessThan(0n);
    expect(after.gap).toBeGreaterThan(-100n * USDC);
    expect((await h.hedger.rebalance(PAIR)).skipped).toBe("within_threshold");
    expect(await h.store.recordedPosition("alpha", PAIR)).toBe(-600_000n * USDC);
  });

  it("does nothing inside the $5K threshold and trades just above it", async () => {
    const h = hedgerSetup();
    h.locks.upsert(lock("buy_base", 5_000n, T0));
    expect((await h.hedger.rebalance(PAIR)).skipped).toBe("within_threshold");
    h.locks.upsert(lock("buy_base", 1n, T0));
    const r = await h.hedger.rebalance(PAIR);
    expect(r.orders).toHaveLength(1);
    expect(r.orders[0]!.side).toBe("buy");
    expect(r.orders[0]!.filled).toBe(5_001n * USDC);
  });

  it("follows a closed lock back down", async () => {
    const h = hedgerSetup();
    const l = lock("sell_base", 200_000n, T0);
    h.locks.upsert(l);
    await h.hedger.rebalance(PAIR);
    h.locks.close(l.key, "settled", T0);
    await h.hedger.rebalance(PAIR);
    expect((await h.hedger.state(PAIR)).position).toBe(0n);
  });

  it("uses its own fills for an unreachable venue and trades nothing there", async () => {
    const h = hedgerSetup(["venue alpha down at minute 1 for 60 seconds"]);
    h.locks.upsert(lock("sell_base", 100_000n, T0));
    await h.hedger.rebalance(PAIR);
    h.clock.advanceMinutes(1);
    h.locks.upsert(lock("sell_base", 50_000n, T0));
    const r = await h.hedger.rebalance(PAIR);
    expect(r.venues[0]).toEqual({ venue: "alpha", sizeMinor: -100_000n * USDC, reachable: false });
    expect(r.skipped).toBe("no_venue");
    h.clock.advanceMinutes(1);
    await h.hedger.rebalance(PAIR);
    const p = (await h.hedger.state(PAIR)).position;
    // The unreachable venue's position counted at the mid: within a few USDC of the notional.
    expect(p > -150_010n * USDC && p < -149_990n * USDC, String(p)).toBe(true);
  });

  it("stops at the slippage cap and leaves the rest for the next run", async () => {
    const h = hedgerSetup(
      [],
      [{ name: "thin", depth: parseMoney("100000", "USDC"), slippageAtDepthBps: 30n }],
    );
    h.locks.upsert(lock("sell_base", 200_000n, T0));
    const r = await h.hedger.rebalance(PAIR);
    // The cap is 15 bps and impact reaches 30 bps at 100K: half the depth fills.
    expect(r.orders.reduce((a, o) => a + o.filled, 0n)).toBe(50_000n * USDC);
    // The rest, in USDC at the mid, of the EURC still to hold (the fills were below the mid).
    const gap = (await h.hedger.state(PAIR)).gap;
    expect(gap < -150_000n * USDC && gap > -150_100n * USDC, String(gap)).toBe(true);
  });

  it("runs one rebalance per pair at a time", async () => {
    const h = hedgerSetup();
    h.locks.upsert(lock("sell_base", 100_000n, T0));
    const [a, b] = await Promise.all([h.hedger.rebalance(PAIR), h.hedger.rebalance(PAIR)]);
    expect([a.skipped, b.skipped]).toContain("busy");
    expect((await h.hedger.state(PAIR)).position).toBe(-100_000n * USDC);
  });

  it("sizes the hedge on the EURC leg, the one that carries the FX risk", async () => {
    // Decision 2026-12-04. A 100K sell_base lock at 1% under the mid owes 99% of 100K × mid in
    // EURC: the hedge holds that much EURC, 99K USDC at the mid, not 100K.
    const h = hedgerSetup();
    const l = lock("sell_base", 100_000n, T0, {
      eurcAmount: (100_000n * USDC * MID0 * 99n) / (100n * 10n ** 18n),
    });
    h.locks.upsert(l);
    expect(eurcExposure([l], PAIR)).toBe(l.eurcAmount);
    const r = await h.hedger.rebalance(PAIR);
    expect(r.target).toBe(-99_000n * USDC);
    // Closing at settlement buys back exactly what was sold, whatever the mid by then.
    h.locks.close(l.key, "settled", T0);
    await h.hedger.rebalance(PAIR);
    expect((await h.hedger.state(PAIR)).position).toBe(0n);
  });

  it("trades USDC for EURC at the mid to open, at the position's entry to close", () => {
    const WAD = 10n ** 18n;
    const m = (9n * WAD) / 10n; // 0.9 EURC per USDC
    // Open: hold 900 EURC more → sell 1,000 USDC.
    expect(usdcGap(900n, 0n, 0n, m)).toBe(-1_000n);
    // Close a short 1,000 USDC opened at 0.8 (holding 800 EURC): buy back 1,000, not 889.
    expect(usdcGap(-800n, -1_000n, 800n, m)).toBe(1_000n);
    expect(usdcGap(-400n, -1_000n, 800n, m)).toBe(500n);
    // Through zero: close all 1,000, then open the rest at the mid.
    expect(usdcGap(-1_250n, -1_000n, 800n, m)).toBe(1_500n);
    expect(usdcGap(0n, -1_000n, 800n, m)).toBe(0n);
  });

  it("records a refused order as failed", async () => {
    const h = hedgerSetup();
    h.venues[0]!.placeOrder = async () => {
      throw new Error("rejected");
    };
    const hedger = h.hedger;
    h.locks.upsert(lock("sell_base", 100_000n, T0));
    const r = await hedger.rebalance(PAIR);
    expect(r.orders[0]!.status).toBe("failed");
    expect(r.orders[0]!.reason.error).toBe("rejected");
  });
});

describe("margin manager", () => {
  async function hedged(steps: string[] = []) {
    const h = hedgerSetup(steps);
    h.locks.upsert(lock("sell_base", 600_000n, T0));
    await h.hedger.rebalance(PAIR);
    const source = new MemoryMarginSource(0n);
    const margin = new MarginManager({
      venues: h.venues,
      source,
      store: h.store,
      clock: h.clock,
      pairs: [PAIR],
      options: MARGIN_OPTIONS,
    });
    return { ...h, source, margin };
  }

  it("sweeps excess margin back to the wallet, down to the 32.5% target", async () => {
    const h = await hedged();
    const [action] = await h.margin.run();
    expect(action!.direction).toBe("from_venue");
    const [level] = await h.margin.levels();
    expect(level!.ratioBps).toBe(3_250n);
    expect(h.source.balanceMinor).toBe(action!.amount);
  });

  it("tops up to the target when a move takes margin under 25%", async () => {
    const h = await hedged(["USDC/EURC +10% at minute 1"]);
    await h.margin.run();
    h.clock.advanceMinutes(1);
    const before = (await h.margin.levels())[0]!;
    expect(before.ratioBps!).toBeLessThan(2_500n);
    const [action] = await h.margin.run();
    expect(action).toMatchObject({ direction: "to_venue", status: "done" });
    expect((await h.margin.levels())[0]!.ratioBps).toBe(3_250n);
  });

  it("records a failed top-up and keeps the wallet whole", async () => {
    const h = await hedged(["USDC/EURC +10% at minute 1"]);
    await h.margin.run();
    const wallet = h.source.balanceMinor;
    h.clock.advanceMinutes(1);
    h.source.failing = true;
    const [action] = await h.margin.run();
    expect(action).toMatchObject({
      direction: "to_venue",
      status: "failed",
      error: "hedge wallet transfer failed",
    });
    expect(h.source.balanceMinor).toBe(wallet);
    expect(h.store.marginTransfers.at(-1)!.status).toBe("failed");
  });

  it("returns the funds when the venue refuses the deposit", async () => {
    const h = await hedged(["USDC/EURC +10% at minute 1"]);
    await h.margin.run();
    const wallet = h.source.balanceMinor;
    h.clock.advanceMinutes(1);
    const venue = h.venues[0] as MockVenue;
    venue.addMargin = async () => {
      throw new Error("venue refused");
    };
    const [action] = await h.margin.run();
    expect(action!.status).toBe("failed");
    expect(h.source.balanceMinor).toBe(wallet);
  });
});

describe("hedge vault margin source", () => {
  const DEPOSIT = "0x00000000000000000000000000000000000000a1" as const;

  async function vaultFunded(room: bigint, steps: string[] = []) {
    const h = hedgerSetup(steps);
    h.locks.upsert(lock("sell_base", 600_000n, T0));
    await h.hedger.rebalance(PAIR);
    const vault = new FakeHedgeVault(room);
    const source = new VaultMarginSource(vault, { alpha: DEPOSIT });
    const margin = new MarginManager({
      venues: h.venues,
      source,
      store: h.store,
      clock: h.clock,
      pairs: [PAIR],
      options: MARGIN_OPTIONS,
    });
    return { ...h, vault, source, margin };
  }

  it("draws a top-up from the pool to the venue's deposit address", async () => {
    const h = await vaultFunded(1_000_000n * USDC, ["USDC/EURC +10% at minute 1"]);
    await h.margin.run(); // sweep the starting excess: repaid to the pool
    expect(h.vault.repays).toHaveLength(1);
    h.clock.advanceMinutes(1);
    const [action] = await h.margin.run();
    expect(action).toMatchObject({ direction: "to_venue", status: "done" });
    expect(h.vault.draws).toEqual([{ to: DEPOSIT, amount: action!.amount }]);
    expect((await h.margin.levels())[0]!.ratioBps).toBe(3_250n);
    expect(await h.source.balance()).toBe(1_000_000n * USDC - action!.amount);
  });

  it("refuses a top-up over what the vault may draw now, without drawing", async () => {
    const h = await vaultFunded(1n * USDC, ["USDC/EURC +10% at minute 1"]);
    await h.margin.run();
    h.clock.advanceMinutes(1);
    const [action] = await h.margin.run();
    expect(action!.status).toBe("failed");
    expect(action!.error).toMatch(/can draw only 1000000 now/);
    expect(h.vault.draws).toEqual([]);
  });

  it("repays the pool when the venue refuses the deposit", async () => {
    const h = await vaultFunded(1_000_000n * USDC, ["USDC/EURC +10% at minute 1"]);
    await h.margin.run();
    h.clock.advanceMinutes(1);
    (h.venues[0] as MockVenue).addMargin = async () => {
      throw new Error("venue refused");
    };
    const [action] = await h.margin.run();
    expect(action!.status).toBe("failed");
    expect(h.vault.repays.at(-1)).toBe(h.vault.draws[0]!.amount);
  });

  it("refuses a venue with no deposit address", async () => {
    const source = new VaultMarginSource(new FakeHedgeVault(10n), {});
    await expect(source.sendTo("beta", 1n)).rejects.toThrow(/no deposit address for venue beta/);
  });

  it("sums the vault-funded venues' equity, and gives up when one cannot be read", async () => {
    const vault = new FakeHedgeVault(0n, 500n);
    const margins = [
      { venue: "alpha", reachable: true, hedgeSize: 0n, equity: 300n, ratioBps: null },
      { venue: "beta", reachable: true, hedgeSize: 0n, equity: 150n, ratioBps: null },
      { venue: "other", reachable: false, hedgeSize: 0n, equity: 0n, ratioBps: null },
    ];
    expect(await hedgeVaultFigures(vault, ["alpha", "beta"], margins)).toEqual({
      outstanding: 500n,
      venueEquity: 450n,
    });
    expect(await hedgeVaultFigures(vault, ["alpha", "other"], margins)).toBeNull();
    vault.outstanding = () => Promise.reject(new Error("rpc down"));
    expect(await hedgeVaultFigures(vault, ["alpha"], margins)).toBeNull();
  });
});

describe("P&L", () => {
  it("floors signed division", () => {
    expect(floorDiv(-7n, 2n)).toBe(-4n);
    expect(floorDiv(7n, 2n)).toBe(3n);
    expect(floorDiv(-6n, 2n)).toBe(-3n);
  });

  it("marks a lock at the venue mid", () => {
    const l = lock("sell_base", 100_000n, T0);
    expect(lockMark(l, MID0)).toBe(0n);
    // USDC up 2%: we receive USDC and pay EURC, so the lock gains.
    const up = (MID0 * 102n) / 100n;
    expect(lockMark(l, up)).toBe(1_960_784_313n);
    expect(lockMark({ ...l, side: "buy_base" }, up)).toBe(-1_960_784_314n); // both rounded against us
  });

  it("is flat across a market move when hedged, apart from the fee earned and trading costs", async () => {
    const h = hedgerSetup(["USDC/EURC +10% at minute 1"]);
    const tracker = new PnlTracker(h.venues);
    const mid = async () => new Map([[PAIR, (await h.venues[0]!.getMid(PAIR)).scaled]]);
    await tracker.update(h.clock.now(), [], await mid());
    const l = lock("sell_base", 600_000n, T0);
    h.locks.upsert(l);
    await h.hedger.rebalance(PAIR);
    h.clock.advanceMinutes(1);
    const { pnl } = await tracker.update(h.clock.now(), await h.locks.active(), await mid());
    const costs = l.fee - pnl; // venue fee 2 bps + impact on $600K
    expect(costs).toBeGreaterThan(0n);
    expect(costs).toBeLessThan(400n * USDC);
  });

  it("hands over the finished day at midnight", async () => {
    const h = hedgerSetup();
    const tracker = new PnlTracker(h.venues);
    await tracker.update(new Date("2026-03-02T23:59:50Z"), [], new Map([[PAIR, MID0]]));
    const r = await tracker.update(new Date("2026-03-03T00:00:00Z"), [], new Map([[PAIR, MID0]]));
    expect(r.finished?.day).toBe("2026-03-02");
    expect(r.pnl).toBe(0n);
  });
});

describe("ledger", () => {
  it("splits exactly, by largest remainder", () => {
    const parts = allocate(
      100n,
      new Map([
        ["a", 1n],
        ["b", 1n],
        ["c", 1n],
      ]),
    );
    expect([...parts.values()]).toEqual([34n, 33n, 33n]);
    const neg = allocate(
      -100n,
      new Map([
        ["a", 1n],
        ["b", 1n],
        ["c", 1n],
      ]),
    );
    expect([...neg.values()].reduce((x, y) => x + y, 0n)).toBe(-100n);
    expect(allocate(5n, new Map([["a", 0n]])).get("a")).toBe(0n);
  });

  it("allocates the day's hedge result by notional × time open, and posts each fee once", async () => {
    const day = "2026-03-02";
    const big = lock("sell_base", 300_000n, new Date("2026-03-01T12:00:00Z"));
    const small = lock("buy_base", 100_000n, new Date("2026-03-02T12:00:00Z"));
    expect(
      secondsOpen(small, new Date("2026-03-02T00:00:00Z"), new Date("2026-03-03T00:00:00Z")),
    ).toBe(43_200n);
    const rows = dayEntries(day, [big, small], { trading: -700n, fees: -70n, funding: 7n });
    const of = (k: string, t: string) => rows.find((r) => r.lockKey === k && r.type === t)?.amount;
    // Weights 300K × 24h and 100K × 12h: 6 to 1.
    expect(of(big.key, "hedge_result")).toBe(-600n);
    expect(of(small.key, "hedge_result")).toBe(-100n);
    expect(of(big.key, "venue_fee")! + of(small.key, "venue_fee")!).toBe(-70n);
    expect(of(big.key, "fee")).toBeUndefined();
    expect(of(small.key, "fee")).toBe(small.fee);

    const store = new MemoryLedgerStore();
    const ledger = new Ledger(store);
    await ledger.closeDay(day, [big, small], { trading: -700n, fees: -70n, funding: 7n });
    await ledger.closeDay(day, [big, small], { trading: 999n, fees: 0n, funding: 0n });
    const sum = await ledger.lockSummary(small.key);
    expect(sum.hedge_result).toBe(-100n);
    expect(sum.net).toBe(sum.fee + sum.hedge_result + sum.funding + sum.venue_fee);
  });

  it("posts a day with no lock open to the book, so its hedge result, funding and fees stay", async () => {
    const day = "2026-03-04";
    // A lock that closed the day before: nothing open on the 4th (zero exposure).
    const closed = lock("sell_base", 300_000n, new Date("2026-03-01T12:00:00Z"), {
      status: "settled",
      closedAt: new Date("2026-03-03T18:00:00Z"),
    });
    const hedge = { trading: -250n, fees: -30n, funding: 4n };
    expect(dayEntries(day, [closed], hedge)).toEqual([
      { day, lockKey: BOOK_KEY, type: "hedge_result", amount: -250n },
      { day, lockKey: BOOK_KEY, type: "funding", amount: 4n },
      { day, lockKey: BOOK_KEY, type: "venue_fee", amount: -30n },
      { day, lockKey: BOOK_KEY, type: "yield", amount: 0n },
    ]);
    const store = new MemoryLedgerStore();
    const ledger = new Ledger(store);
    await ledger.closeDay(day, [], hedge);
    await ledger.closeDay(day, [], { trading: 999n, fees: 0n, funding: 0n });
    const book = await ledger.lockSummary(BOOK_KEY);
    expect(book).toMatchObject({ hedge_result: -250n, funding: 4n, venue_fee: -30n, net: -276n });
    // A quiet day (no lock, nothing at the venues) posts nothing.
    expect(dayEntries("2026-03-05", [], { trading: 0n, fees: 0n, funding: 0n })).toEqual([]);
  });
});

describe("reconciliation", () => {
  async function setup() {
    const h = hedgerSetup();
    const a = lock("sell_base", 100_000n, T0);
    const b = lock("buy_base", 40_000n, T0);
    h.locks.upsert(a);
    h.locks.upsert(b);
    await h.hedger.rebalance(PAIR);
    const chain: ChainLock[] = [a, b].map(
      ({ key, pair, side, status, usdcNotional, eurcAmount, reserve }) => ({
        key,
        pair,
        side,
        status,
        usdcNotional,
        eurcAmount,
        reserve: reserve!,
      }),
    );
    const pool = { reserved: 14_000n * USDC };
    const chainState = {
      locks: async () => chain,
      netExposure: async () => 60_000n * USDC,
      reservedAssets: async () => pool.reserved,
    };
    const events = new MemoryRiskEventStore();
    const runs = new MemoryReconciliationStore();
    const paused: string[] = [];
    const actions = {
      alert: async () => {},
      pause: async (r: string) => {
        paused.push(r);
      },
    };
    const reconciler = new Reconciler({
      chain: chainState,
      mirror: h.locks,
      venues: h.venues,
      hedges: h.store,
      events,
      runs,
      actions,
      clock: h.clock,
      pairs: [PAIR],
    });
    return { ...h, a, b, chain, pool, reconciler, events, runs, paused };
  }

  it("passes when the chain, database and venue agree", async () => {
    const s = await setup();
    const run = await s.reconciler.run();
    expect(run.ok).toBe(true);
    expect(s.paused).toEqual([]);
  });

  it("reads the chain at the block the mirror has indexed, so a newer lock is no mismatch", async () => {
    const s = await setup();
    // Block 101 has a third lock the indexer (cursor at block 100) has not reached yet.
    const c = lock("sell_base", 5_000n, T0);
    const late = { ...c, reserve: c.reserve! };
    const at: Array<bigint | undefined> = [];
    const chainAt = {
      locks: async (b?: bigint) => {
        at.push(b);
        return b !== undefined && b <= 100n ? s.chain : [...s.chain, late];
      },
      netExposure: async (_p: unknown, b?: bigint) =>
        b !== undefined && b <= 100n ? 60_000n * USDC : 65_000n * USDC,
      reservedAssets: async (b?: bigint) =>
        b !== undefined && b <= 100n ? s.pool.reserved : s.pool.reserved + late.reserve,
    };
    const deps = {
      chain: chainAt,
      mirror: s.locks,
      venues: s.venues,
      hedges: s.store,
      events: s.events,
      runs: s.runs,
      actions: { alert: async () => {}, pause: async () => {} },
      clock: s.clock,
      pairs: [PAIR],
    };
    // Read at the latest block (no cursor), the run races the indexer and reports mismatches.
    expect((await new Reconciler(deps).run()).ok).toBe(false);
    // Read at the cursor, the same chain agrees.
    const run = await new Reconciler({ ...deps, mirrorBlock: async () => 100n }).run();
    expect(run.ok).toBe(true);
    expect(at.at(-1)).toBe(100n);
  });

  it("catches a lock row changed in the database", async () => {
    const s = await setup();
    s.locks.upsert({ ...s.a, usdcNotional: s.a.usdcNotional + 1n });
    const run = await s.reconciler.run();
    expect(run.ok).toBe(false);
    expect(run.mismatches).toContainEqual(
      expect.objectContaining({ kind: "chain_vs_db", subject: s.a.key, field: "usdcNotional" }),
    );
    expect(run.mismatches).toContainEqual(expect.objectContaining({ kind: "exposure" }));
    expect(s.paused).toHaveLength(1);
    expect((await s.events.openEvents())[0]).toMatchObject({
      rule: "reconciliation",
      severity: "hard",
    });
  });

  it("keeps a pause that failed and sends it on retry", async () => {
    const s = await setup();
    s.locks.upsert({ ...s.a, usdcNotional: s.a.usdcNotional + 1n });
    let fail = true;
    const sent: string[] = [];
    const reconciler = new Reconciler({
      chain: {
        locks: async () => s.chain,
        netExposure: async () => 60_000n * USDC,
        reservedAssets: async () => s.pool.reserved,
      },
      mirror: s.locks,
      venues: s.venues,
      hedges: s.store,
      events: s.events,
      runs: s.runs,
      actions: {
        alert: async () => {},
        pause: async (r: string) => {
          if (fail) throw new Error("rpc down");
          sent.push(r);
        },
      },
      clock: s.clock,
      pairs: [PAIR],
    });
    await expect(reconciler.run()).rejects.toThrow("rpc down");
    expect(s.runs.runs).toHaveLength(1);
    await expect(reconciler.retryPause()).rejects.toThrow("rpc down");
    fail = false;
    expect(await reconciler.retryPause()).toBe(true);
    expect(sent).toHaveLength(1);
    expect(await reconciler.retryPause()).toBe(false);
  });

  it("catches a venue position that our fills do not explain", async () => {
    const s = await setup();
    await s.venues[0]!.placeOrder({ pair: PAIR, side: "buy", size: parseMoney("1", "USDC") });
    const run = await s.reconciler.run();
    expect(run.mismatches).toEqual([
      expect.objectContaining({
        kind: "venue_vs_fills",
        expected: (-60_000n * USDC).toString(),
        actual: (-59_999n * USDC).toString(),
      }),
    ]);
    expect(s.paused).toHaveLength(1);
  });

  it("catches a missing event", async () => {
    const s = await setup();
    s.chain.push({
      key: "5042002:999",
      pair: PAIR,
      side: "sell_base",
      status: "active",
      usdcNotional: 1n,
      eurcAmount: 1n,
      reserve: 0n,
    });
    const run = await s.reconciler.run();
    expect(run.mismatches).toContainEqual(
      expect.objectContaining({ subject: "5042002:999", actual: "missing in database" }),
    );
    expect(s.runs.runs).toHaveLength(1);
  });

  it("catches a lock reserve that differs between chain and database", async () => {
    const s = await setup();
    s.locks.upsert({ ...s.a, reserve: s.a.reserve! - 1n });
    const run = await s.reconciler.run();
    expect(run.mismatches).toContainEqual(
      expect.objectContaining({ kind: "chain_vs_db", subject: s.a.key, field: "reserve" }),
    );
  });

  it("catches pool reserves that the active locks do not explain", async () => {
    const s = await setup();
    s.pool.reserved += 1n;
    const run = await s.reconciler.run();
    expect(run.ok).toBe(false);
    expect(run.mismatches).toEqual([
      expect.objectContaining({
        kind: "pool_reserve",
        subject: "CertaPool",
        field: "reservedAssets",
        expected: (14_000n * USDC).toString(),
        actual: (14_000n * USDC + 1n).toString(),
      }),
    ]);
    expect(s.paused).toHaveLength(1);
  });

  describe("deposits, maturity, parties and per-customer exposure", () => {
    const CUSTOMER = "0x00000000000000000000000000000000000000aA";
    const RECEIVER = "0x00000000000000000000000000000000000000bB";
    async function full() {
      const s = await setup();
      const extra = (l: typeof s.a) => ({
        deposit: l.usdcNotional / 20n,
        rate: 1_080_000n,
        customer: CUSTOMER,
        receiver: RECEIVER,
      });
      for (const l of [s.a, s.b]) s.locks.upsert({ ...l, ...extra(l) });
      // The chain returns checksummed addresses; the mirror may store them lower-cased.
      s.chain.forEach((c, i) => {
        const l = [s.a, s.b][i]!;
        Object.assign(c, { ...extra(l), maturity: l.maturity });
      });
      const onchain = {
        held: (s.a.usdcNotional + s.b.usdcNotional) / 20n,
        exposure: s.a.usdcNotional + s.b.usdcNotional,
      };
      const reconciler = new Reconciler({
        chain: {
          locks: async () => s.chain,
          netExposure: async () => 60_000n * USDC,
          reservedAssets: async () => s.pool.reserved,
          escrowHeld: async () => onchain.held,
          customerExposure: async (c: string) =>
            c.toLowerCase() === CUSTOMER.toLowerCase() ? onchain.exposure : 0n,
        },
        mirror: s.locks,
        venues: s.venues,
        hedges: s.store,
        events: s.events,
        runs: s.runs,
        actions: { alert: async () => {}, pause: async () => {} },
        clock: s.clock,
        pairs: [PAIR],
      });
      return { ...s, onchain, reconciler };
    }

    it("passes when they agree, whatever the address case", async () => {
      const s = await full();
      s.locks.upsert({ ...s.locks.locks.get(s.a.key)!, customer: CUSTOMER.toLowerCase() });
      expect((await s.reconciler.run()).mismatches).toEqual([]);
    });

    it("catches a deposit, rate, maturity, customer or receiver that differs", async () => {
      const s = await full();
      const row = s.locks.locks.get(s.a.key)!;
      s.locks.upsert({
        ...row,
        deposit: row.deposit! + 1n,
        rate: row.rate! + 1n,
        maturity: new Date(row.maturity.getTime() + 1000),
        receiver: CUSTOMER,
      });
      const fields = (await s.reconciler.run()).mismatches
        .filter((m) => m.kind === "chain_vs_db")
        .map((m) => m.field)
        .sort();
      expect(fields).toEqual(["deposit", "maturity", "rate", "receiver"]);
    });

    it("catches escrow holding more or less than the active deposits", async () => {
      const s = await full();
      s.onchain.held += 1n;
      expect((await s.reconciler.run()).mismatches).toEqual([
        expect.objectContaining({
          kind: "escrow",
          subject: "CollateralEscrow",
          field: "totalHeld",
        }),
      ]);
    });

    it("catches a customer's on-chain exposure that their active locks do not explain", async () => {
      const s = await full();
      s.onchain.exposure -= 1n;
      expect((await s.reconciler.run()).mismatches).toEqual([
        expect.objectContaining({ kind: "exposure", field: "customerExposure" }),
      ]);
    });

    it("expects zero exposure once a customer's locks have all closed", async () => {
      const s = await full();
      for (const [i, l] of [s.a, s.b].entries()) {
        s.chain[i] = { ...s.chain[i]!, status: "settled" };
        s.locks.upsert({
          ...s.locks.locks.get(l.key)!,
          status: "settled",
          closedAt: s.clock.now(),
        });
      }
      s.pool.reserved = 0n;
      s.onchain.held = 0n;
      const run = await s.reconciler.run();
      expect(run.mismatches.filter((m) => m.field === "customerExposure")).toEqual([
        expect.objectContaining({ expected: "0", actual: s.onchain.exposure.toString() }),
      ]);
    });
  });

  it("counts only active locks' reserves", async () => {
    const s = await setup();
    // b settles on-chain and in the mirror: its reserve is released from the pool.
    s.chain[1] = { ...s.chain[1]!, status: "settled" };
    s.locks.upsert({ ...s.b, status: "settled", closedAt: s.clock.now() });
    s.pool.reserved = 10_000n * USDC;
    const chainLocks = s.chain;
    expect(chainLocks.filter((l) => l.status === "active")).toHaveLength(1);
    const run = await s.reconciler.run();
    expect(run.mismatches.filter((m) => m.kind === "pool_reserve")).toEqual([]);
  });
});

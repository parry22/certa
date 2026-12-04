/**
 * Phase 3 acceptance, on mocks:
 *   1. A seeded month of 1,000 random locks: unhedged exposure is within $5K at least 99% of
 *      the time, the venues agree with our fills at the end, and nothing is liquidated.
 *   2. Scripted shocks are detected within 30 seconds with the right severity.
 */
import { describe, expect, it } from "vitest";
import type { MockVenue, ScenarioStep } from "@certa/adapters";
import { abs, MemoryLockSource, type LockView } from "./exposure.js";
import { Hedger } from "./hedger.js";
import { Ledger } from "./ledger.js";
import { MarginManager, MemoryMarginSource } from "./margin.js";
import { PnlTracker } from "./pnl.js";
import { Reconciler } from "./reconcile.js";
import { RiskMonitor, riskOptions } from "./risk-monitor.js";
import { collectSnapshot, type FeedLimits } from "./snapshot.js";
import {
  MemoryHedgeStore,
  MemoryLedgerStore,
  MemoryReconciliationStore,
  MemoryRiskEventStore,
  type RiskEventRecord,
} from "./stores.js";
import {
  CONFIG,
  HEDGE_OPTIONS,
  lock,
  MARGIN_OPTIONS,
  market,
  PAIR,
  RecordingActions,
  USDC,
} from "./testing.js";

/** Small seeded PRNG (mulberry32), so the simulation is the same on every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FEED_LIMITS: FeedLimits = {
  maxStalenessSeconds: CONFIG.pricing.maxFeedStalenessSeconds,
  maxDeviationBps: CONFIG.pricing.maxFeedDeviationBps,
  maxClockSkewSeconds: 5,
};

/** The whole engine on mocks: two venues, a hedge wallet, a pool of $10M. */
function engine(steps: Array<string | ScenarioStep>, start?: string) {
  const m = market(steps, start);
  const venues = [
    m.venue({ name: "alpha", feeBps: 2n, fundingBps: -150 }),
    m.venue({ name: "beta", feeBps: 3n, fundingBps: -100, midOffsetBps: 1n }),
  ];
  const locks = new MemoryLockSource();
  const store = new MemoryHedgeStore();
  const hedger = new Hedger({ venues, locks, store, clock: m.clock, options: HEDGE_OPTIONS });
  const wallet = new MemoryMarginSource(2_000_000n * USDC);
  const margin = new MarginManager({
    venues,
    source: wallet,
    store,
    clock: m.clock,
    pairs: [PAIR],
    options: MARGIN_OPTIONS,
  });
  const pnl = new PnlTracker(venues);
  const events = new MemoryRiskEventStore();
  const actions = new RecordingActions();
  const monitor = new RiskMonitor({ events, actions, options: riskOptions(CONFIG.riskMonitor) });
  const pool = {
    utilisationBps: async () => 2_000n,
    totalAssets: async () => 10_000_000n * USDC,
  };
  let failedTopUps: string[] = [];
  /** One 10-second sweep: hedge, keep margin in band, then the risk tick. */
  const sweep = async () => {
    await hedger.rebalance(PAIR);
    const done = await margin.run();
    failedTopUps = done.filter((a) => a.status === "failed").map((a) => a.venue);
    const { snapshot, finishedDay } = await collectSnapshot(
      {
        clock: m.clock,
        pairs: [PAIR],
        hedger,
        margin,
        venues,
        feeds: m.feeds,
        feedLimits: FEED_LIMITS,
        pool,
        locks,
        pnl,
      },
      failedTopUps,
    );
    const tick = await monitor.tick(snapshot);
    return { snapshot, finishedDay, tick };
  };
  return {
    ...m,
    venues,
    locks,
    store,
    hedger,
    wallet,
    margin,
    pnl,
    events,
    actions,
    monitor,
    sweep,
  };
}

describe("acceptance: a seeded month of random locks", () => {
  it("keeps unhedged exposure within $5K at least 99% of the time", async () => {
    const random = rng(20261202);
    const start = Date.parse("2026-03-01T00:00:00.000Z");
    const MONTH_MS = Number(process.env.SIM_DAYS ?? 30) * 86_400_000;
    const LATENCY_MS = 3_000; // lock event seen by the indexer and picked up by the hedger
    const SWEEP_MS = CONFIG.hedging.sweepIntervalMs;

    // A random walk: one move a day, up to ±0.6%. (The mock compounds moves as an exact
    // fraction, so hundreds of small steps would make every price read slow.)
    const steps: ScenarioStep[] = [];
    for (let d = 1; d < 30; d++) {
      steps.push({
        atMs: d * 86_400_000 + Math.floor(random() * 86_400_000),
        kind: "move",
        pair: PAIR,
        bps: Math.round((random() - 0.5) * 120),
      });
    }
    // One venue drops out for five minutes; the other keeps hedging.
    steps.push({ atMs: 10 * 86_400_000, kind: "venueDown", durationMs: 300_000, venue: "alpha" });
    const e = engine(steps, "2026-03-01T00:00:00.000Z");

    // 1,000 locks: random time, side, size $1K–$50K, tenor 1–90 days; 5% cancelled early.
    type Ev = {
      at: number;
      kind: "open" | "close";
      lock: LockView;
      status?: "settled" | "cancelled";
    };
    const evs: Ev[] = [];
    for (let i = 0; i < 1000; i++) {
      const at = start + Math.floor(random() * MONTH_MS);
      const size = 1_000n + BigInt(Math.floor(random() * 49_000));
      const l = lock(random() < 0.5 ? "sell_base" : "buy_base", size, new Date(at));
      const tenorMs = (1 + Math.floor(random() * 90)) * 86_400_000;
      evs.push({ at, kind: "open", lock: l });
      if (random() < 0.05) {
        evs.push({
          at: at + Math.floor(random() * tenorMs),
          kind: "close",
          lock: l,
          status: "cancelled",
        });
      } else {
        evs.push({ at: at + tenorMs, kind: "close", lock: l, status: "settled" });
      }
    }
    const timeline = evs.filter((x) => x.at < start + MONTH_MS).sort((a, b) => a.at - b.at);

    const threshold = HEDGE_OPTIONS.thresholdMinor;
    let unhedgedMs = 0;
    let worst = 0n;
    let lastAt = start;
    let lastGap = 0n;
    const ledger = new Ledger(new MemoryLedgerStore());
    let daysClosed = 0;
    const advanceTo = async (t: number) => {
      if (abs(lastGap) > threshold) unhedgedMs += t - lastAt;
      e.clock.advance(t - lastAt);
      lastAt = t;
    };
    const measure = async () => {
      lastGap = (await e.hedger.state(PAIR)).gap;
      if (abs(lastGap) > worst) worst = abs(lastGap);
    };

    // Walk the month: lock events, the hedger run LATENCY_MS after each, and a full sweep
    // (hedge + margin + risk tick) every 10 seconds while a gap is open, or once a minute.
    let nextSweep = start + SWEEP_MS;
    let i = 0;
    let pendingHedge: number | null = null;
    while (lastAt < start + MONTH_MS) {
      const nextEvent = i < timeline.length ? timeline[i]!.at : Infinity;
      const t = Math.min(nextEvent, pendingHedge ?? Infinity, nextSweep, start + MONTH_MS);
      await advanceTo(t);
      if (t === start + MONTH_MS) break;
      if (t === nextEvent) {
        const ev = timeline[i++]!;
        if (ev.kind === "open") e.locks.upsert(ev.lock);
        else e.locks.close(ev.lock.key, ev.status!, new Date(ev.at));
        pendingHedge ??= t + LATENCY_MS;
      } else if (t === pendingHedge) {
        pendingHedge = null;
        await e.hedger.rebalance(PAIR);
      } else {
        const { finishedDay } = await e.sweep();
        if (finishedDay) {
          const from = new Date(`${finishedDay.day}T00:00:00Z`);
          await ledger.closeDay(
            finishedDay.day,
            await e.locks.openDuring(from, new Date(from.getTime() + 86_400_000)),
            finishedDay.venues,
          );
          daysClosed++;
        }
        nextSweep = t + (abs(lastGap) > threshold ? SWEEP_MS : 60_000);
      }
      await measure();
    }

    const share = unhedgedMs / MONTH_MS;
    // Reported, so the run's figures are visible in the test output.
    console.log(
      `month: ${timeline.length} lock events, unhedged over $5K ${(share * 100).toFixed(3)}% of the time ` +
        `(${Math.round(unhedgedMs / 1000)} s), worst gap $${worst / USDC}, orders ${e.store.orders.length}, ` +
        `margin transfers ${e.store.marginTransfers.length}, net hedge $${(await e.hedger.state(PAIR)).position / USDC}, days in ledger ${daysClosed}`,
    );
    if (process.env.SIM_DEBUG) {
      console.log(
        e.events.events
          .map(
            (x) =>
              `${x.openedAt.toISOString()} ${x.severity} ${x.rule} ${x.subject} ${x.value} ${x.threshold}`,
          )
          .join("\n"),
      );
      const t = e.store.marginTransfers;
      console.log(
        t
          .slice(0, 40)
          .map(
            (x) => `${x.at.toISOString()} ${x.venue} ${x.direction} ${x.amount / USDC} ${x.status}`,
          )
          .join("\n"),
      );
    }
    expect(share).toBeLessThan(0.01);
    expect(daysClosed).toBeGreaterThanOrEqual(29);
    for (const v of e.venues as MockVenue[]) expect(v.liquidations).toBe(0);
    expect(e.store.orders.filter((o) => o.status === "failed")).toEqual([]);
    // The only hard breach is the scripted outage: alpha unreachable for over 60 s pauses
    // new locks (rule D3), while beta keeps hedging.
    const hard = e.events.events
      .filter((x) => x.severity === "hard")
      .map((x) => `${x.rule} ${x.subject}`);
    expect(hard).toEqual(["venue_down alpha"]);
    expect(e.events.events.filter((x) => x.rule === "margin_top_up_failed")).toEqual([]);
    // Gross venue positions stay close to the net hedge (no venues drifting apart).
    let gross = 0n;
    for (const v of e.venues) gross += abs((await v.getPosition(PAIR)).sizeMinor);
    expect(gross - abs((await e.hedger.state(PAIR)).position)).toBeLessThanOrEqual(
      HEDGE_OPTIONS.maxChildMinor,
    );

    // The venues agree with our records at the end of the month.
    const run = await new Reconciler({
      chain: {
        locks: async () => [...e.locks.locks.values()].map((l) => ({ ...l, reserve: l.reserve! })),
        netExposure: async () => (await e.hedger.state(PAIR)).net,
        // The pool reserves exactly what the active locks reserve.
        reservedAssets: async () =>
          [...e.locks.locks.values()]
            .filter((l) => l.status === "active")
            .reduce((sum, l) => sum + l.reserve!, 0n),
      },
      mirror: e.locks,
      venues: e.venues,
      hedges: e.store,
      events: e.events,
      runs: new MemoryReconciliationStore(),
      actions: e.actions,
      clock: e.clock,
      pairs: [PAIR],
    }).run();
    expect(run.mismatches).toEqual([]);
    // About 50 s alone; 350 s on a CI runner while every package builds at once.
  }, 900_000);
});

describe("acceptance: shocks are detected within 30 seconds", () => {
  /** Run sweeps every 10 s for `minutes`, returning each event with the time it opened. */
  async function shock(steps: string[], minutes: number, book = 600_000n) {
    const e = engine(steps);
    const t0 = e.clock.now().getTime();
    e.locks.upsert(lock("sell_base", book, e.clock.now()));
    await e.sweep();
    for (let s = 10; s <= minutes * 60; s += 10) {
      e.clock.advance(10_000);
      await e.sweep();
    }
    const at = (ev: RiskEventRecord) => (ev.openedAt.getTime() - t0) / 1000;
    return { e, events: e.events.events.map((ev) => ({ ...ev, sec: at(ev) })) };
  }

  it("USDC/EURC +4% in a minute: soft market move at once, margin falls but stays above the floor after top-up", async () => {
    const { e, events } = await shock(["USDC/EURC +4% at minute 5"], 8);
    const move = events.find((x) => x.rule === "market_move")!;
    expect(move.severity).toBe("soft");
    expect(move.sec - 300).toBeLessThanOrEqual(30);
    expect(e.actions.widened).toBe(true);
    expect(e.actions.paused).toBe(false);
    const level = (await e.margin.levels())[0]!;
    expect(level.ratioBps!).toBeGreaterThanOrEqual(BigInt(MARGIN_OPTIONS.floorBps));
  });

  it("a +25% jump with the hedge wallet unable to pay: margin under 15%, pause and page", async () => {
    const e = engine(["USDC/EURC +25% at minute 2"]);
    e.locks.upsert(lock("sell_base", 600_000n, e.clock.now()));
    await e.sweep(); // hedges and sweeps the venues down to the 32.5% target
    e.wallet.failing = true;
    for (let s = 10; s <= 180; s += 10) {
      e.clock.advance(10_000);
      await e.sweep();
    }
    const rules = e.events.events.map((x) => `${x.severity} ${x.rule}`);
    expect(rules).toContain("soft margin_top_up_failed");
    expect(rules).toContain("hard margin");
    const hard = e.events.events.find((x) => x.rule === "margin" && x.severity === "hard")!;
    expect(hard.openedAt.getTime() - Date.parse("2026-03-02T00:02:00Z")).toBeLessThanOrEqual(
      30_000,
    );
    expect(e.actions.paused).toBe(true);
    expect(e.actions.kinds()).toContain("page");
  });

  it("venue down at minute 3 for 120 seconds: soft within 30 s, hard at 60 s, then recovers", async () => {
    const { e, events } = await shock(["venue alpha down at minute 3 for 120 seconds"], 7);
    const soft = events.find((x) => x.rule === "venue_down" && x.severity === "soft")!;
    const hard = events.find((x) => x.rule === "venue_down" && x.severity === "hard")!;
    expect(soft.sec - 180).toBeLessThanOrEqual(30);
    expect(hard.sec - 180).toBeGreaterThanOrEqual(60);
    expect(hard.sec - 180).toBeLessThanOrEqual(70);
    expect(e.actions.paused).toBe(true);
    expect(soft.resolvedAt).not.toBeNull();
    expect(hard.resolvedAt).not.toBeNull();
  });

  it("one feed stale: soft within 30 s of passing the 60-second limit, no pause", async () => {
    const { e, events } = await shock(["feed chainlink stale at minute 2"], 5);
    const ev = events.find((x) => x.rule === "feeds")!;
    expect(ev.severity).toBe("soft");
    expect(ev.sec - (120 + 60)).toBeLessThanOrEqual(30);
    expect(events.filter((x) => x.rule === "feeds" && x.severity === "hard")).toEqual([]);
    expect(e.actions.paused).toBe(false);
  });

  it("both feeds stale: hard within 30 s of passing the limit, pauses", async () => {
    const { e, events } = await shock(
      ["feed chainlink stale at minute 2", "feed stablefx stale at minute 2"],
      5,
    );
    const hard = events.find((x) => x.rule === "feeds" && x.severity === "hard")!;
    expect(hard.sec - (120 + 60)).toBeLessThanOrEqual(30);
    expect(e.actions.paused).toBe(true);
  });

  it("a hard breach pauses but hedging carries on", async () => {
    const { e } = await shock(
      ["feed chainlink stale at minute 1", "feed stablefx stale at minute 1"],
      3,
    );
    expect(e.actions.paused).toBe(true);
    e.locks.upsert(lock("buy_base", 200_000n, e.clock.now()));
    await e.sweep();
    // Sized on the EURC legs: within the fills' slippage of the USDC notional.
    const p = (await e.hedger.state(PAIR)).position;
    expect(p > -400_010n * USDC && p < -399_990n * USDC, String(p)).toBe(true);
  });
});

/**
 * The long-running loops the services run, kept here so the services stay thin and the same
 * code runs in tests.
 *
 *   HedgeLoop: rebalance on each lock event and every sweep (10 s), keep margin in band,
 *              snapshot positions and funding (60 s). One run per pair at a time, across
 *              processes, through a PairLock (Redis in the service).
 *   RiskLoop:  every 10 s, snapshot → risk monitor → actions; posts the ledger when the UTC
 *              day rolls over.
 */
import type { Clock } from "@certa/adapters";
import type { Pair } from "@certa/types";
import type { Alerter } from "./alerts.js";
import type { BufferControl } from "./buffers.js";
import type { LockSource } from "./exposure.js";
import type { Hedger, RebalanceResult } from "./hedger.js";
import type { Ledger } from "./ledger.js";
import type { MarginAction, MarginManager } from "./margin.js";
import type { VenueTotals } from "./pnl.js";
import type { RiskActions, RiskMonitor, TickResult } from "./risk-monitor.js";
import { collectSnapshot, type SnapshotDeps } from "./snapshot.js";
import type { RiskEventRecord } from "./stores.js";

/** Mutual exclusion per pair, across processes. */
export interface PairLock {
  /** Runs `fn` holding the pair's lock; returns null without running it if the lock is taken. */
  withLock<T>(pair: Pair, fn: () => Promise<T>): Promise<T | null>;
}

export class MemoryPairLock implements PairLock {
  readonly #held = new Set<Pair>();
  async withLock<T>(pair: Pair, fn: () => Promise<T>): Promise<T | null> {
    if (this.#held.has(pair)) return null;
    this.#held.add(pair);
    try {
      return await fn();
    } finally {
      this.#held.delete(pair);
    }
  }
}

export interface LoopLog {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface HedgeLoopDeps {
  hedger: Hedger;
  margin: MarginManager;
  pairs: readonly Pair[];
  lock: PairLock;
  clock: Clock;
  log: LoopLog;
  sweepMs: number;
  snapshotMs: number;
}

export class HedgeLoop {
  #timers: NodeJS.Timeout[] = [];
  #lastSnapshot: Date;
  /** Venues whose last top-up failed (read by an in-process risk loop). */
  lastFailedTopUps: string[] = [];

  constructor(private readonly d: HedgeLoopDeps) {
    this.#lastSnapshot = d.clock.now();
  }

  /** A lock event on `pair` (from the indexer's queue). */
  async onLockEvent(pair: Pair): Promise<RebalanceResult | null> {
    return this.d.lock.withLock(pair, () => this.#rebalance(pair));
  }

  async #rebalance(pair: Pair): Promise<RebalanceResult> {
    const r = await this.d.hedger.rebalance(pair);
    if (r.orders.length > 0) {
      this.d.log.info(
        {
          pair,
          gap: r.gap.toString(),
          orders: r.orders.map((o) => ({
            venue: o.venue,
            side: o.side,
            size: o.size.toString(),
            filled: o.filled.toString(),
            status: o.status,
          })),
        },
        "rebalanced",
      );
    }
    return r;
  }

  /** One sweep: margin, then every pair. */
  async sweep(): Promise<MarginAction[]> {
    // Margin first, so a venue that is flat or short of margin can take the hedge that follows.
    const actions = await this.d.margin.run();
    for (const pair of this.d.pairs) await this.onLockEvent(pair);
    this.lastFailedTopUps = actions
      .filter((a) => a.status === "failed" && a.direction === "to_venue")
      .map((a) => a.venue);
    for (const a of actions) {
      this.d.log[a.status === "done" ? "info" : "error"](
        {
          venue: a.venue,
          direction: a.direction,
          amount: a.amount.toString(),
          status: a.status,
          error: a.error,
        },
        "margin transfer",
      );
    }
    return actions;
  }

  async snapshot(): Promise<void> {
    const since = this.#lastSnapshot;
    this.#lastSnapshot = this.d.clock.now();
    await this.d.hedger.snapshot(this.d.pairs, since);
  }

  start(): void {
    // A sweep can outlast its interval (each vault draw or repay waits for a receipt). The next
    // one must not start meanwhile: it would read the same low equity and draw margin again.
    const running = new Set<string>();
    const guard = (name: string, fn: () => Promise<unknown>) => () => {
      if (running.has(name)) return;
      running.add(name);
      fn()
        .catch((err) => this.d.log.error({ err }, `${name} failed`))
        .finally(() => running.delete(name));
    };
    this.#timers.push(
      setInterval(
        guard("sweep", () => this.sweep()),
        this.d.sweepMs,
      ),
    );
    this.#timers.push(
      setInterval(
        guard("snapshot", () => this.snapshot()),
        this.d.snapshotMs,
      ),
    );
  }

  stop(): void {
    for (const t of this.#timers) clearInterval(t);
    this.#timers = [];
  }
}

/** What a risk breach does, in a running service. */
export class ServiceRiskActions implements RiskActions {
  constructor(
    private readonly d: {
      alerter: Alerter;
      buffers: BufferControl;
      /** Sends the on-chain pause (idempotent). */
      pause: (reason: string) => Promise<unknown>;
      log: LoopLog;
    },
  ) {}
  async alert(e: RiskEventRecord, opts: { page: boolean }) {
    this.d.log[e.severity === "hard" ? "error" : "info"]({ event: e }, "risk breach");
    await this.d.alerter.alert(e, opts);
  }
  async widenBuffers(reason: string) {
    const v = await this.d.buffers.widen(reason);
    if (v !== null) this.d.log.info({ version: v }, "quote buffers widened");
  }
  async restoreBuffers() {
    const v = await this.d.buffers.restore();
    if (v !== null) this.d.log.info({ version: v }, "quote buffers restored");
  }
  async pause(reason: string) {
    const tx = await this.d.pause(reason);
    this.d.log.error({ tx, reason }, "new locks paused");
  }
  async resolved(e: RiskEventRecord) {
    await this.d.alerter.resolved(e);
  }
}

export interface RiskLoopDeps {
  snapshot: SnapshotDeps;
  monitor: RiskMonitor;
  ledger: Ledger;
  locks: LockSource;
  /** Venues whose margin top-up failed since the last tick. */
  failedTopUps: () => Promise<string[]>;
  log: LoopLog;
  intervalMs: number;
}

export class RiskLoop {
  #timer: NodeJS.Timeout | null = null;
  #running = false;
  /**
   * Finished days whose ledger has not been posted yet. The P&L tracker reports a finished day
   * once (the new day is stored first), so a failed post is kept and retried every tick.
   */
  readonly #unposted: Array<{ day: string; venues: VenueTotals }> = [];

  constructor(private readonly d: RiskLoopDeps) {}

  async tick(): Promise<TickResult | null> {
    if (this.#running) return null; // a slow tick is never overlapped by the next
    this.#running = true;
    try {
      const { snapshot, finishedDay } = await collectSnapshot(
        this.d.snapshot,
        await this.d.failedTopUps(),
      );
      if (finishedDay) this.#unposted.push(finishedDay);
      // A ledger failure must not stop the risk rules from running this tick.
      await this.#postLedger();
      return await this.d.monitor.tick(snapshot);
    } finally {
      this.#running = false;
    }
  }

  async #postLedger(): Promise<void> {
    while (this.#unposted.length > 0) {
      const { day, venues } = this.#unposted[0]!;
      try {
        const from = new Date(`${day}T00:00:00.000Z`);
        const locks = await this.d.locks.openDuring(from, new Date(from.getTime() + 86_400_000));
        // Posting is idempotent, so a retry after a partial failure posts nothing twice.
        const rows = await this.d.ledger.closeDay(day, locks, venues);
        this.d.log.info({ day, rows: rows.length }, "ledger day closed");
        this.#unposted.shift();
      } catch (err) {
        this.d.log.error({ err, day }, "ledger day not posted; retrying next tick");
        return;
      }
    }
  }

  start(): void {
    this.#timer = setInterval(() => {
      this.tick().catch((err) => this.d.log.error({ err }, "risk tick failed"));
    }, this.d.intervalMs);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}

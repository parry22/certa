/**
 * Reconciliation: compare the chain, our database mirror and the venues.
 *
 *   chain vs database: every lock's status, side, pair, amounts, reserve, deposit, rate,
 *                      maturity, customer and receiver, and locks missing on either side (a
 *                      missed or invented event)
 *   exposure:          RiskManager.netExposure per pair vs the net of the mirror's active locks;
 *                      RiskManager.customerExposure per customer vs the customer's active locks,
 *                      on-chain and in the mirror
 *   escrow:            CollateralEscrow.totalHeld vs the deposits of the active locks
 *   pool reserves:     CertaPool.reservedAssets vs the reserves of the active locks, on-chain
 *                      and in the mirror
 *   venue vs fills:    each venue's position vs the signed sum of our recorded fills
 *                      (skipped while venues are mocks: their positions live in the hedger's
 *                      memory and start again from zero on a restart; `checked.venues` is 0)
 *
 * Any mismatch is saved with the run, opens a hard risk event and pauses new locks. The event
 * stays open until a person reviews it (the risk monitor does not close it).
 */
import { randomUUID } from "node:crypto";
import type { Clock, FxVenue } from "@certa/adapters";
import type { Pair } from "@certa/types";
import { netExposure, type LockSide, type LockStatus, type LockView } from "./exposure.js";
import type { LoopLog } from "./loops.js";
import { RECONCILIATION_RULE, type RiskActions } from "./risk-monitor.js";
import type {
  HedgeStore,
  Mismatch,
  ReconciliationRecord,
  ReconciliationStore,
  RiskEventStore,
} from "./stores.js";

/** A lock as the chain stores it. */
export interface ChainLock {
  key: string;
  pair: Pair;
  side: LockSide;
  status: LockStatus;
  usdcNotional: bigint;
  eurcAmount: bigint;
  reserve: bigint;
  /** Compared with the mirror when both sides have them. */
  customer?: string;
  receiver?: string;
  maturity?: Date;
  /** The USDC deposit held in CollateralEscrow while the lock is active. */
  deposit?: bigint;
  rate?: bigint;
}

/**
 * The chain, read at block `at` when given (else at the latest block). Reconciliation reads at
 * the block the mirror has indexed up to, so a lock created or settled in the last few blocks
 * is not a mismatch only because the indexer has not reached it yet.
 */
export interface ChainState {
  /** Every lock the chain knows about. */
  locks(at?: bigint): Promise<ChainLock[]>;
  netExposure(pair: Pair, at?: bigint): Promise<bigint>;
  /** CertaPool.reservedAssets. */
  reservedAssets(at?: bigint): Promise<bigint>;
  /** CollateralEscrow.totalHeld. Without it the escrow check is skipped. */
  escrowHeld?(at?: bigint): Promise<bigint>;
  /** RiskManager.customerExposure. Without it the per-customer check is skipped. */
  customerExposure?(customer: string, at?: bigint): Promise<bigint>;
}

/** The database's copy of every lock (all statuses). */
export interface LockMirror {
  all(): Promise<LockView[]>;
}

export interface ReconcilerDeps {
  chain: ChainState;
  mirror: LockMirror;
  venues: readonly FxVenue[];
  hedges: HedgeStore;
  events: RiskEventStore;
  runs: ReconciliationStore;
  actions: Pick<RiskActions, "alert" | "pause">;
  clock: Clock;
  pairs: readonly Pair[];
  /**
   * The last block the mirror has indexed (the LockManager indexer cursor), or null before the
   * first range. When given, the chain is read at that block. Without it the chain is read at
   * the latest block, which races the indexer.
   */
  mirrorBlock?: () => Promise<bigint | null>;
}

/** Attempts to read the mirror while its cursor stands still, before reading it anyway. */
const MIRROR_READ_ATTEMPTS = 5;

const FIELDS = ["pair", "side", "status", "usdcNotional", "eurcAmount"] as const;

/** Fields compared only when the chain read and the mirror row both carry them. */
const OPTIONAL_FIELDS = ["reserve", "deposit", "rate", "maturity", "customer", "receiver"] as const;

function show(v: bigint | string | Date): string {
  if (v instanceof Date) return v.toISOString();
  return typeof v === "string" ? v.toLowerCase() : v.toString();
}

/** Sum of active locks' USDC notional per customer (lower-cased address). */
function exposureByCustomer(
  locks: ReadonlyArray<{ status: LockStatus; customer?: string; usdcNotional: bigint }>,
): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const l of locks) {
    if (l.customer === undefined) continue;
    const c = l.customer.toLowerCase();
    out.set(c, (out.get(c) ?? 0n) + (l.status === "active" ? l.usdcNotional : 0n));
  }
  return out;
}

export function compareLocks(chain: readonly ChainLock[], db: readonly LockView[]): Mismatch[] {
  const out: Mismatch[] = [];
  const byKey = new Map(db.map((l) => [l.key, l]));
  for (const c of chain) {
    const d = byKey.get(c.key);
    byKey.delete(c.key);
    if (d === undefined) {
      out.push({
        kind: "chain_vs_db",
        subject: c.key,
        field: "lock",
        expected: "present",
        actual: "missing in database",
      });
      continue;
    }
    for (const f of FIELDS) {
      if (String(c[f]) !== String(d[f])) {
        out.push({
          kind: "chain_vs_db",
          subject: c.key,
          field: f,
          expected: String(c[f]),
          actual: String(d[f]),
        });
      }
    }
    for (const f of OPTIONAL_FIELDS) {
      const cv = c[f];
      const dv = d[f];
      if (cv === undefined || dv === undefined) continue;
      if (show(cv) !== show(dv)) {
        out.push({
          kind: "chain_vs_db",
          subject: c.key,
          field: f,
          expected: show(cv),
          actual: show(dv),
        });
      }
    }
  }
  for (const key of byKey.keys()) {
    out.push({
      kind: "chain_vs_db",
      subject: key,
      field: "lock",
      expected: "missing",
      actual: "present in database only",
    });
  }
  return out;
}

export class Reconciler {
  /**
   * The pause a run asked for that did not go through. Retried by `retryPause` (the daily
   * scheduler calls it every check) until it does. The risk monitor leaves reconciliation
   * events alone, so nothing else would. Kept in memory: after a restart a person has the page.
   */
  #pendingPause: string | null = null;

  constructor(private readonly d: ReconcilerDeps) {}

  /** Retry a failed pause. True when one was pending and went through now. */
  async retryPause(): Promise<boolean> {
    const reason = this.#pendingPause;
    if (reason === null) return false;
    await this.d.actions.pause(reason);
    if (this.#pendingPause === reason) this.#pendingPause = null;
    return true;
  }

  /**
   * The mirror and the block it is complete up to. The indexer commits each range with its
   * cursor, so a mirror read between two equal cursor reads is exactly the chain at that block.
   */
  async #readMirror(): Promise<{ at: bigint | undefined; dbLocks: LockView[] }> {
    if (!this.d.mirrorBlock) return { at: undefined, dbLocks: await this.d.mirror.all() };
    for (let attempt = 1; ; attempt++) {
      const before = await this.d.mirrorBlock();
      const dbLocks = await this.d.mirror.all();
      const after = await this.d.mirrorBlock();
      if (before === after || attempt >= MIRROR_READ_ATTEMPTS) {
        return { at: after ?? undefined, dbLocks };
      }
    }
  }

  async run(): Promise<ReconciliationRecord> {
    const startedAt = this.d.clock.now();
    const { at, dbLocks } = await this.#readMirror();
    const chainLocks = await this.d.chain.locks(at);
    const mismatches = compareLocks(chainLocks, dbLocks);

    for (const pair of this.d.pairs) {
      const onchain = await this.d.chain.netExposure(pair, at);
      const mirrored = netExposure(dbLocks, pair);
      if (onchain !== mirrored) {
        mismatches.push({
          kind: "exposure",
          subject: pair,
          field: "netExposure",
          expected: onchain.toString(),
          actual: mirrored.toString(),
        });
      }
    }

    // Each customer's exposure on-chain must be exactly their active locks, on-chain and
    // mirrored. Customers whose locks have all closed must be back at zero.
    const customerExposure = this.d.chain.customerExposure?.bind(this.d.chain);
    if (customerExposure) {
      const fromChainLocks = exposureByCustomer(chainLocks);
      const fromMirror = exposureByCustomer(dbLocks);
      for (const [customer, expected] of fromChainLocks) {
        const onchain = await customerExposure(customer, at);
        if (onchain !== expected) {
          mismatches.push({
            kind: "exposure",
            subject: customer,
            field: "customerExposure",
            expected: expected.toString(),
            actual: onchain.toString(),
          });
        }
        const mirrored = fromMirror.get(customer);
        if (mirrored !== undefined && mirrored !== expected) {
          mismatches.push({
            kind: "exposure",
            subject: customer,
            field: "customer active notional",
            expected: expected.toString(),
            actual: mirrored.toString(),
          });
        }
      }
    }

    // Every active lock's deposit, and nothing else, sits in CollateralEscrow.
    const escrowHeld = this.d.chain.escrowHeld?.bind(this.d.chain);
    if (escrowHeld && chainLocks.every((l) => l.status !== "active" || l.deposit !== undefined)) {
      const held = await escrowHeld(at);
      const deposits = chainLocks
        .filter((l) => l.status === "active")
        .reduce((sum, l) => sum + (l.deposit ?? 0n), 0n);
      if (held !== deposits) {
        mismatches.push({
          kind: "escrow",
          subject: "CollateralEscrow",
          field: "totalHeld",
          expected: deposits.toString(),
          actual: held.toString(),
        });
      }
    }

    // The pool's reserves must be exactly the active locks' reserves, on-chain and mirrored.
    const reserved = await this.d.chain.reservedAssets(at);
    const activeReserve = (ls: ReadonlyArray<{ status: LockStatus; reserve?: bigint }>) =>
      ls.filter((l) => l.status === "active").reduce((sum, l) => sum + (l.reserve ?? 0n), 0n);
    const fromChain = activeReserve(chainLocks);
    if (reserved !== fromChain) {
      mismatches.push({
        kind: "pool_reserve",
        subject: "CertaPool",
        field: "reservedAssets",
        expected: fromChain.toString(),
        actual: reserved.toString(),
      });
    }
    if (dbLocks.every((l) => l.status !== "active" || l.reserve !== undefined)) {
      const fromDb = activeReserve(dbLocks);
      if (fromDb !== fromChain) {
        mismatches.push({
          kind: "pool_reserve",
          subject: "mirror",
          field: "active reserves",
          expected: fromChain.toString(),
          actual: fromDb.toString(),
        });
      }
    }

    for (const v of this.d.venues) {
      for (const pair of this.d.pairs) {
        // An unreachable venue throws: a run that cannot see a venue has not reconciled it.
        const actual = (await v.getPosition(pair)).sizeMinor;
        const recorded = await this.d.hedges.recordedPosition(v.name, pair);
        if (actual !== recorded) {
          mismatches.push({
            kind: "venue_vs_fills",
            subject: `${v.name} ${pair}`,
            field: "position",
            expected: recorded.toString(),
            actual: actual.toString(),
          });
        }
      }
    }

    const id = randomUUID();
    let riskEventId: string | null = null;
    if (mismatches.length > 0) {
      const event = await this.d.events.open({
        rule: RECONCILIATION_RULE,
        subject: id,
        severity: "hard",
        value: `${mismatches.length} mismatch${mismatches.length === 1 ? "" : "es"}`,
        threshold: "none",
        action: "pause, page; review required",
        openedAt: this.d.clock.now(),
        details: { mismatches: mismatches.slice(0, 50) },
      });
      riskEventId = event.id;
      let pauseError: unknown = null;
      const reason = `reconciliation run ${id}: ${event.value}`;
      try {
        await this.d.actions.pause(reason);
      } catch (err) {
        pauseError = err;
        this.#pendingPause = reason;
      }
      await this.d.actions.alert(event, { page: true });
      if (pauseError !== null) {
        await this.#save(id, startedAt, chainLocks.length, mismatches, riskEventId);
        throw pauseError;
      }
    }
    return this.#save(id, startedAt, chainLocks.length, mismatches, riskEventId);
  }

  async #save(
    id: string,
    startedAt: Date,
    locks: number,
    mismatches: Mismatch[],
    riskEventId: string | null,
  ) {
    const rec: ReconciliationRecord = {
      id,
      startedAt,
      finishedAt: this.d.clock.now(),
      ok: mismatches.length === 0,
      checked: { locks, pairs: this.d.pairs.length, venues: this.d.venues.length },
      mismatches,
      riskEventId,
    };
    await this.d.runs.save(rec);
    return rec;
  }
}

/** One reconciliation run as the workers log and return it. */
export interface ReconcileSummary {
  id: string;
  ok: boolean;
  mismatches: number;
}

/**
 * Run reconciliation once per UTC day (D8): the first run after each UTC midnight, checked
 * every `checkEveryMs`. `run` also serves an on-demand run (the "reconcile" job).
 *
 * With `lastRunAt` (the newest stored run), a process that starts on a day with no run yet
 * (it was down, or restarted, across midnight) runs at its first check instead of waiting for
 * the next midnight. Each check also retries a pause that a run asked for and did not get.
 * A failed run is logged; the next day's run is tried as usual. Runs never overlap.
 */
export function dailyReconciliation(
  reconciler: Pick<Reconciler, "run"> & Partial<Pick<Reconciler, "retryPause">>,
  log: LoopLog,
  opts: {
    now?: () => Date;
    checkEveryMs?: number;
    lastRunAt?: () => Promise<Date | null>;
  } = {},
): { run: () => Promise<ReconcileSummary>; stop: () => void } {
  const now = opts.now ?? (() => new Date());
  const day = () => now().toISOString().slice(0, 10);
  let inFlight: Promise<ReconcileSummary> | null = null;
  const run = (): Promise<ReconcileSummary> => {
    inFlight ??= (async () => {
      try {
        const r = await reconciler.run();
        log[r.ok ? "info" : "error"](
          { run: r.id, mismatches: r.mismatches.length, checked: r.checked },
          "reconciliation",
        );
        return { id: r.id, ok: r.ok, mismatches: r.mismatches.length };
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };
  // Null until the first check has asked the store (when it can).
  let lastDay: string | null = opts.lastRunAt ? null : day();
  const check = async () => {
    if (reconciler.retryPause && (await reconciler.retryPause())) {
      log.error({}, "reconciliation pause sent on retry");
    }
    const today = day();
    if (lastDay === null) {
      const last = await opts.lastRunAt!();
      lastDay = last !== null && last.toISOString().slice(0, 10) === today ? today : "";
    }
    if (today === lastDay) return;
    lastDay = today;
    await run();
  };
  const timer = setInterval(() => {
    check().catch((err: unknown) => log.error({ err }, "reconciliation failed"));
  }, opts.checkEveryMs ?? 60_000);
  timer.unref?.();
  return { run, stop: () => clearInterval(timer) };
}

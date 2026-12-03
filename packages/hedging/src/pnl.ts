/**
 * Book value and daily P&L, in USDC minor units.
 *
 * The book is the locks plus the hedges. A lock is marked at the venue mid m (EURC per
 * USDC, 18 decimals), at spot: forward points over the remaining tenor are left out, which
 * moves the figure by far less than the loss limits it is checked against.
 *   sell_base (we receive N USDC, pay E EURC):  N − E / m
 *   buy_base  (we receive E EURC, pay N USDC):  E / m − N
 * Venue accounts contribute their trading result: realised + unrealised P&L, fees and
 * funding. Margin moved in or out is not P&L and is left out.
 *
 * Daily P&L = book value now − book value at the start of the UTC day + fees earned today.
 * A lock that closes during the day keeps the last mark it had while active, so its hedge
 * unwinding is not mistaken for a loss.
 *
 * The start of the day is stored (PnlDayStore) and the day so far is checkpointed, so a
 * restart does not reset the day's figure, and the daily-loss limits keep counting:
 *   restart within the day:   carry on from the stored start and the last checkpoint
 *   restart across midnight:  the new day starts from the stored close of the day before
 *                             (what the book was worth when last seen), so a loss made while
 *                             the process was down counts today rather than disappearing.
 *                             When the last stored close is older than yesterday the day
 *                             starts from the first snapshot instead: several days of moves
 *                             are not one day's loss.
 */
import type { FxVenue } from "@certa/adapters";
import type { Pair } from "@certa/types";
import type { LockView } from "./exposure.js";
import {
  MemoryPnlDayStore,
  type PnlBasis,
  type PnlDayRecord,
  type PnlDayStart,
  type PnlDayStore,
} from "./stores.js";

const WAD = 10n ** 18n;

/** Signed floor division (bigint `/` truncates toward zero). */
export function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
}

/** Rounded against the book: EURC we owe is valued up, EURC we receive is valued down. */
export function lockMark(lock: LockView, mid: bigint): bigint {
  const num = lock.eurcAmount * WAD;
  return lock.side === "sell_base"
    ? lock.usdcNotional + floorDiv(-num, mid)
    : floorDiv(num, mid) - lock.usdcNotional;
}

export interface VenueTotals {
  /** realised + unrealised P&L */
  trading: bigint;
  fees: bigint;
  funding: bigint;
}

export const ZERO_TOTALS: VenueTotals = { trading: 0n, fees: 0n, funding: 0n };

export function addTotals(a: VenueTotals, b: VenueTotals): VenueTotals {
  return { trading: a.trading + b.trading, fees: a.fees + b.fees, funding: a.funding + b.funding };
}

export function subTotals(a: VenueTotals, b: VenueTotals): VenueTotals {
  return { trading: a.trading - b.trading, fees: a.fees - b.fees, funding: a.funding - b.funding };
}

/** Totals across reachable venues; an unreachable venue keeps its last known totals. */
export async function venueTotals(
  venues: readonly FxVenue[],
  last: Map<string, VenueTotals>,
): Promise<VenueTotals> {
  let sum = ZERO_TOTALS;
  for (const v of venues) {
    try {
      const a = await v.getAccount();
      const t: VenueTotals = {
        trading: a.totals.realisedPnlMinor + a.unrealisedPnlMinor,
        fees: a.totals.feesMinor,
        funding: a.totals.fundingMinor,
      };
      last.set(v.name, t);
      sum = addTotals(sum, t);
    } catch {
      sum = addTotals(sum, last.get(v.name) ?? ZERO_TOTALS);
    }
  }
  return sum;
}

const DAY_MS = 86_400_000;
export const utcDay = (d: Date): string => d.toISOString().slice(0, 10);
export const dayStart = (d: Date): Date => new Date(Math.floor(d.getTime() / DAY_MS) * DAY_MS);
const dayBefore = (day: string): string =>
  utcDay(new Date(Date.parse(`${day}T00:00:00.000Z`) - DAY_MS));

export interface PnlDay {
  day: string;
  basis: PnlBasis;
  recordedAt: Date;
  /** Marks of the baseline locks that had one. */
  startMarks: Map<string, bigint>;
  /** Every baseline lock (its fee was earned before the day started). */
  baseline: Set<string>;
  /** Venue totals at the start of the day (or when the tracker started). */
  venuesAtStart: VenueTotals;
}

export interface PnlTrackerOptions {
  /** Where the day's start and checkpoints are kept; in memory when not given. */
  store?: PnlDayStore;
  /**
   * False for venues whose account totals start again from zero when the process restarts
   * (mock venues live in process memory). Their figures then continue from the last checkpoint
   * instead of reading the reset as a loss. Default true.
   */
  venuesDurable?: boolean;
  /** Checkpoint the day at most this often. Default one minute. */
  checkpointMs?: number;
}

export type FinishedDay = { day: string; venues: VenueTotals };

/**
 * Tracks the book through the day. `update` is called on every risk tick; it returns the
 * day's P&L so far and, when a day ended since the last call (or, after a restart, a day whose
 * ledger was not closed), the finished day.
 */
export class PnlTracker {
  #day: PnlDay | null = null;
  /** Venue totals at the last update, in the stored frame (see #offset). */
  #venuesNow: VenueTotals = ZERO_TOTALS;
  /**
   * What the venues read minus the stored frame. Zero for durable venues; for mock venues, the
   * jump from their reset after a restart.
   */
  #offset: VenueTotals = ZERO_TOTALS;
  /** Last mark of each lock seen active today. */
  #marks = new Map<string, bigint>();
  #feesToday = 0n;
  /** Locks whose fee was counted today. */
  #feeLocks = new Set<string>();
  #lastCheckpoint: number | null = null;
  readonly #lastVenue = new Map<string, VenueTotals>();
  readonly #store: PnlDayStore;
  readonly #durable: boolean;
  readonly #checkpointMs: number;

  constructor(
    private readonly venues: readonly FxVenue[],
    opts: PnlTrackerOptions = {},
  ) {
    this.#store = opts.store ?? new MemoryPnlDayStore();
    this.#durable = opts.venuesDurable ?? true;
    this.#checkpointMs = opts.checkpointMs ?? 60_000;
  }

  /** The day being tracked, or null before the first update. */
  current(): { day: string; basis: PnlBasis; recordedAt: Date } | null {
    if (this.#day === null) return null;
    return { day: this.#day.day, basis: this.#day.basis, recordedAt: this.#day.recordedAt };
  }

  async update(
    now: Date,
    active: readonly LockView[],
    mids: ReadonlyMap<Pair, bigint>,
  ): Promise<{ pnl: bigint; finished: FinishedDay | null }> {
    const read = await venueTotals(this.venues, this.#lastVenue);
    const today = utcDay(now);
    let finished: FinishedDay | null = null;
    if (this.#day === null) finished = await this.#load(now, today, active, mids, read);
    else if (this.#day.day !== today) finished = await this.#rollover(now, today, active);
    const day = this.#day!;
    const venuesNow = subTotals(read, this.#offset);
    this.#venuesNow = venuesNow;
    for (const l of active) {
      const mid = mids.get(l.pair);
      if (mid !== undefined) this.#marks.set(l.key, lockMark(l, mid));
      if (utcDay(l.openedAt) === today && !day.baseline.has(l.key) && !this.#feeLocks.has(l.key)) {
        this.#feeLocks.add(l.key);
        this.#feesToday += l.fee;
      }
    }
    let locksNow = 0n;
    for (const m of this.#marks.values()) locksNow += m;
    let locksStart = 0n;
    for (const m of day.startMarks.values()) locksStart += m;
    const hedge = subTotals(venuesNow, day.venuesAtStart);
    const pnl =
      locksNow - locksStart + hedge.trading + hedge.fees + hedge.funding + this.#feesToday;
    if (
      this.#lastCheckpoint === null ||
      now.getTime() - this.#lastCheckpoint >= this.#checkpointMs
    ) {
      await this.#checkpoint(now);
    }
    return { pnl, finished };
  }

  /** First update of this process: carry on with a stored day, or start one. */
  async #load(
    now: Date,
    today: string,
    active: readonly LockView[],
    mids: ReadonlyMap<Pair, bigint>,
    read: VenueTotals,
  ): Promise<FinishedDay | null> {
    const prev = await this.#store.latest(today);
    if (prev !== null && prev.day === today) {
      this.#adopt(prev, read);
      return null;
    }
    // The last stored day's ledger was never closed (the process stopped before its midnight).
    const finished: FinishedDay | null =
      prev?.close != null
        ? { day: prev.day, venues: subTotals(prev.close.venues, prev.startVenues) }
        : null;
    let start: PnlDayStart;
    if (prev?.close != null && prev.day === dayBefore(today)) {
      start = this.#fromClose(now, today, prev.close.marks, prev.close.venues, active);
    } else {
      // Started mid-day: today's P&L counts from now, so what is open now is the baseline.
      const startMarks = new Map<string, bigint | null>();
      for (const l of active) {
        const mid = mids.get(l.pair);
        startMarks.set(l.key, mid === undefined ? null : lockMark(l, mid));
      }
      start = {
        day: today,
        basis: "first_snapshot",
        recordedAt: now,
        startMarks,
        startVenues: read,
      };
    }
    const { day, created } = await this.#store.start(start);
    this.#adopt(day, read);
    return created ? finished : null;
  }

  /** Midnight while running: the new day starts from the last values of the old one. */
  async #rollover(
    now: Date,
    today: string,
    active: readonly LockView[],
  ): Promise<FinishedDay | null> {
    const old = this.#day!;
    const finished = { day: old.day, venues: subTotals(this.#venuesNow, old.venuesAtStart) };
    // The old day's final close, so what is stored matches what the ledger is given.
    await this.#checkpoint(now);
    const read = addTotals(this.#venuesNow, this.#offset);
    const start = this.#fromClose(now, today, this.#marks, this.#venuesNow, active);
    const { day, created } = await this.#store.start(start);
    this.#adopt(day, read);
    return created ? finished : null;
  }

  #fromClose(
    now: Date,
    today: string,
    marks: ReadonlyMap<string, bigint>,
    venues: VenueTotals,
    active: readonly LockView[],
  ): PnlDayStart {
    const keys = new Set(active.map((l) => l.key));
    return {
      day: today,
      basis: "previous_close",
      recordedAt: now,
      startMarks: new Map([...marks].filter(([k]) => keys.has(k))),
      startVenues: venues,
    };
  }

  /** Take a stored day as this process's state. `read`: what the venues read now. */
  #adopt(d: PnlDayRecord, read: VenueTotals): void {
    const startMarks = new Map<string, bigint>();
    for (const [k, m] of d.startMarks) if (m !== null) startMarks.set(k, m);
    this.#day = {
      day: d.day,
      basis: d.basis,
      recordedAt: d.recordedAt,
      startMarks,
      baseline: new Set(d.startMarks.keys()),
      venuesAtStart: d.startVenues,
    };
    const stored = d.close?.venues ?? d.startVenues;
    this.#offset = this.#durable ? ZERO_TOTALS : subTotals(read, stored);
    this.#venuesNow = stored;
    this.#marks = new Map(d.close?.marks ?? startMarks);
    this.#feesToday = d.close?.feesToday ?? 0n;
    this.#feeLocks = new Set(d.close?.feeLocks ?? []);
    this.#lastCheckpoint = d.close?.at.getTime() ?? null;
  }

  async #checkpoint(now: Date): Promise<void> {
    await this.#store.checkpoint(this.#day!.day, {
      at: now,
      marks: this.#marks,
      venues: this.#venuesNow,
      feesToday: this.#feesToday,
      feeLocks: [...this.#feeLocks],
    });
    this.#lastCheckpoint = now.getTime();
  }
}

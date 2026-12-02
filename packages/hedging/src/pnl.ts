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
 */
import type { FxVenue } from "@certa/adapters";
import type { Pair } from "@certa/types";
import type { LockView } from "./exposure.js";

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

export interface PnlDay {
  day: string;
  /** Venue totals at the start of the day (or when the tracker started). */
  venuesAtStart: VenueTotals;
}

/**
 * Tracks the book through the day. `update` is called on every risk tick; it returns the
 * day's P&L so far and, when the UTC day changed since the last call, the finished day.
 */
export class PnlTracker {
  #day: PnlDay | null = null;
  #venuesNow: VenueTotals = ZERO_TOTALS;
  /** Last mark of each lock seen active today. */
  #marks = new Map<string, bigint>();
  /** Marks of locks that were active at the start of the day. */
  #startMarks = new Map<string, bigint>();
  #feesToday = 0n;
  #feeCounted = new Set<string>();
  readonly #lastVenue = new Map<string, VenueTotals>();

  constructor(private readonly venues: readonly FxVenue[]) {}

  async update(
    now: Date,
    active: readonly LockView[],
    mids: ReadonlyMap<Pair, bigint>,
  ): Promise<{ pnl: bigint; finished: { day: string; venues: VenueTotals } | null }> {
    const venuesNow = await venueTotals(this.venues, this.#lastVenue);
    const today = utcDay(now);
    let finished: { day: string; venues: VenueTotals } | null = null;
    if (this.#day === null || this.#day.day !== today) {
      if (this.#day !== null) {
        finished = {
          day: this.#day.day,
          venues: subTotals(this.#venuesNow, this.#day.venuesAtStart),
        };
      }
      if (this.#day === null) {
        // Started mid-day: today's P&L counts from now, so what is open now is the baseline.
        for (const l of active) {
          const mid = mids.get(l.pair);
          if (mid !== undefined) this.#marks.set(l.key, lockMark(l, mid));
          this.#feeCounted.add(l.key);
        }
      }
      // A new day starts from the last values of the old one.
      const start = this.#day === null ? venuesNow : this.#venuesNow;
      this.#startMarks = new Map([...this.#marks].filter(([k]) => active.some((l) => l.key === k)));
      this.#marks = new Map(this.#startMarks);
      this.#day = { day: today, venuesAtStart: start };
      this.#feesToday = 0n;
    }
    this.#venuesNow = venuesNow;
    for (const l of active) {
      const mid = mids.get(l.pair);
      if (mid !== undefined) this.#marks.set(l.key, lockMark(l, mid));
      if (!this.#feeCounted.has(l.key) && utcDay(l.openedAt) === today) {
        this.#feeCounted.add(l.key);
        this.#feesToday += l.fee;
      }
    }
    let locksNow = 0n;
    for (const m of this.#marks.values()) locksNow += m;
    let locksStart = 0n;
    for (const m of this.#startMarks.values()) locksStart += m;
    const hedge = subTotals(venuesNow, this.#day.venuesAtStart);
    const pnl =
      locksNow - locksStart + hedge.trading + hedge.fees + hedge.funding + this.#feesToday;
    return { pnl, finished };
  }
}

/**
 * The P&L ledger: per lock and per day, fee earned, hedge result, funding and venue fees.
 *
 * Hedges are netted, so one venue position covers many locks. Each day's hedge result,
 * funding and venue fees are allocated across the locks open that day in proportion to
 * notional × seconds open that day (decision D6). Allocation is exact: the shares add up
 * to the day's total, with the remainder handed out by largest remainder (ties by key).
 * The fee is posted on the day the lock opened. Yield stays 0 until the pool earns any.
 * A day with no lock open posts its venue totals to BOOK_KEY instead.
 */
import type { LockView } from "./exposure.js";
import { dayStart, floorDiv, type VenueTotals } from "./pnl.js";
import type { LedgerRecord, LedgerStore, LedgerType } from "./stores.js";

const DAY_MS = 86_400_000;

/**
 * The ledger key of a day with no lock open: its hedge result, funding and venue fees belong
 * to the book as a whole, not to a lock.
 */
export const BOOK_KEY = "book";

/** Seconds of [from, to) during which `lock` was open. */
export function secondsOpen(lock: LockView, from: Date, to: Date): bigint {
  const start = Math.max(lock.openedAt.getTime(), from.getTime());
  const end = Math.min(lock.closedAt?.getTime() ?? Infinity, to.getTime());
  return end > start ? BigInt(Math.floor((end - start) / 1000)) : 0n;
}

/** Split `total` across `weights` exactly (largest remainder; ties by key order). */
export function allocate(total: bigint, weights: ReadonlyMap<string, bigint>): Map<string, bigint> {
  const out = new Map<string, bigint>();
  let sumW = 0n;
  for (const w of weights.values()) sumW += w;
  if (sumW === 0n || total === 0n) {
    for (const k of weights.keys()) out.set(k, 0n);
    return out;
  }
  const rem: Array<{ k: string; r: bigint }> = [];
  let given = 0n;
  for (const [k, w] of weights) {
    const share = floorDiv(total * w, sumW);
    out.set(k, share);
    given += share;
    rem.push({ k, r: total * w - share * sumW });
  }
  rem.sort((a, b) => (a.r === b.r ? (a.k < b.k ? -1 : 1) : a.r > b.r ? -1 : 1));
  let left = total - given; // 0 ≤ left < number of locks
  for (const { k } of rem) {
    if (left <= 0n) break;
    out.set(k, out.get(k)! + 1n);
    left -= 1n;
  }
  return out;
}

/** Ledger rows for one finished UTC day. */
export function dayEntries(
  day: string,
  locks: readonly LockView[],
  hedge: VenueTotals,
): LedgerRecord[] {
  const from = dayStart(new Date(`${day}T00:00:00Z`));
  const to = new Date(from.getTime() + DAY_MS);
  const weights = new Map<string, bigint>();
  for (const l of [...locks].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const w = l.usdcNotional * secondsOpen(l, from, to);
    if (w > 0n) weights.set(l.key, w);
  }
  const rows: LedgerRecord[] = [];
  // No lock open all day (zero exposure), yet the venues still had a result, funding or fees
  // (a position closing out, funding on a residual hedge): the book carries them, so the day
  // is never lost.
  const bookOnly =
    weights.size === 0 && (hedge.trading !== 0n || hedge.funding !== 0n || hedge.fees !== 0n);
  if (bookOnly) weights.set(BOOK_KEY, 1n);
  const add = (type: LedgerType, total: bigint) => {
    for (const [lockKey, amount] of allocate(total, weights))
      rows.push({ day, lockKey, type, amount });
  };
  add("hedge_result", hedge.trading);
  add("funding", hedge.funding);
  add("venue_fee", hedge.fees);
  add("yield", 0n);
  for (const l of locks) {
    if (l.openedAt.toISOString().slice(0, 10) === day) {
      rows.push({ day, lockKey: l.key, type: "fee", amount: l.fee });
    }
  }
  return rows;
}

export class Ledger {
  constructor(private readonly store: LedgerStore) {}

  /** Post a finished day (idempotent: a day posted twice keeps its first rows). */
  async closeDay(
    day: string,
    locks: readonly LockView[],
    hedge: VenueTotals,
  ): Promise<LedgerRecord[]> {
    const rows = dayEntries(day, locks, hedge);
    await this.store.post(rows);
    return rows;
  }

  /** Per-lock totals by type, plus net. */
  async lockSummary(lockKey: string): Promise<Record<LedgerType | "net", bigint>> {
    const sum: Record<LedgerType | "net", bigint> = {
      fee: 0n,
      hedge_result: 0n,
      funding: 0n,
      venue_fee: 0n,
      yield: 0n,
      net: 0n,
    };
    for (const r of await this.store.entries({ lockKey })) {
      sum[r.type] += r.amount;
      sum.net += r.amount;
    }
    return sum;
  }
}

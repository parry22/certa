/**
 * Per-lock hedge attribution: what one lock earned WeaveOS once its hedge is counted, against the
 * margin its quote priced in (decision 2026-12-04, "Hedge demo: simulated market").
 *
 * All amounts are USDC minor units, signed: positive is earned by WeaveOS. Rates are EURC per
 * USDC with 18 decimals. N is the lock's USDC notional, R its rate, F the fair forward and m
 * the market mid when the lock settles.
 *
 *   lock P&L    the pool's side at settlement, marked at m:
 *                 sell_base (pool receives N USDC, pays N·R EURC): N − N·R / m
 *                 buy_base  (pool receives N·R EURC, pays N USDC): N·R / m − N
 *   hedge P&L   the hedger's slice for this lock, sized on its EURC leg (decision 2026-12-04):
 *               Q = N·R / e of USDC, short for sell_base and long for buy_base, opened at the
 *               entry fill e and closed at the exit fill x:
 *                 short: Q·(e − x) / x        long: Q·(x − e) / x
 *               so that lock + hedge = N − N·R / e (sell_base) whatever the mid at the end
 *   venue fees  the slice's share of the entry and exit fills' fees
 *   funding     funding on the slice while it was open
 *   fee         WeaveOS's fee on the lock (paid upfront)
 *   net         fee + lock P&L + hedge P&L + venue fees + funding
 *
 *   priced margin  what the quote expected WeaveOS to keep once the hedge costs it priced in are
 *                  paid: fee + spread to the fair forward − priced hedge cost, where
 *                    spread      = N·(F − R) / F  (sell_base),  N·(R − F) / F  (buy_base)
 *                    hedge cost  = N × the quote's hedgeCostBps (two venue fees, slippage and
 *                                  funding net of the forward points; signed)
 *
 * PASS when |net − priced margin| ≤ 0.05% of N. The partner markup is the partner's and is
 * left out on both sides.
 */
import type { LockSide } from "./exposure.js";
import { floorDiv } from "./pnl.js";

const WAD = 10n ** 18n;

/** The target: net result within this many hundredths of a basis point of N (0.05%). */
export const TOLERANCE_BPS = 5n;

/** "2.000000" → 2 × 10^18; "0.9183" → 0.9183 × 10^18. Plain non-negative decimals only. */
export function wadOf(s: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,18}))?$/.exec(s.trim());
  if (!m) throw new Error(`not a decimal: "${s.slice(0, 40)}"`);
  return BigInt(m[1]!) * WAD + BigInt((m[2] ?? "").padEnd(18, "0"));
}

/** "-1.25" or "3" as WAD: a signed plain decimal (quote components such as hedgeCostBps). */
export function signedWadOf(s: string): bigint {
  const t = s.trim();
  return t.startsWith("-") ? -wadOf(t.slice(1)) : wadOf(t);
}

/** Round half away from zero (for reported amounts that are not booked). */
function divNearest(a: bigint, b: bigint): bigint {
  const neg = a < 0n !== b < 0n;
  const [x, y] = [a < 0n ? -a : a, b < 0n ? -b : b];
  const q = (x * 2n + y) / (2n * y);
  return neg ? -q : q;
}

/** What attribution needs from a lock and its quote. */
export interface AttributedLock {
  key: string;
  side: LockSide;
  usdcNotional: bigint;
  /** The EURC leg: what the customer receives on sell_base, delivers on buy_base. */
  eurcAmount: bigint;
  rate: bigint;
  /** WeaveOS's fee, USDC minor units. */
  fee: bigint;
  /** From the quote's components; null when the lock has no quote here (not made via /v1). */
  quote: { spot: bigint; forward: bigint; hedgeCostBps: string; bufferBps: string } | null;
}

/** One hedge fill attributed to the lock (its average rate, the mid when sent, the fee). */
export interface HedgeLeg {
  rate: bigint;
  mid: bigint | null;
  /** Size filled by the order this leg comes from, USDC minor units, and that order's fee. */
  filled: bigint;
  fee: bigint;
  at: Date;
}

export interface AttributionInput {
  lock: AttributedLock;
  entry: HedgeLeg | null;
  exit: HedgeLeg | null;
  /** Where the lock is marked: the mid at settlement (or now, while it is open). */
  markMid: bigint;
  /** Funding on the slice while open, signed USDC minor units. */
  funding: bigint;
}

export interface PricedMargin {
  fee: bigint;
  spread: bigint;
  hedgeCost: bigint;
  total: bigint;
}

export interface LockAttribution {
  lockKey: string;
  side: LockSide;
  usdcNotional: bigint;
  rate: bigint;
  entryRate: bigint | null;
  /** The exit fill, or null while the hedge slice is open (the hedge is then marked at markMid). */
  exitRate: bigint | null;
  markMid: bigint;
  fee: bigint;
  lockPnl: bigint;
  hedgePnl: bigint;
  venueFees: bigint;
  funding: bigint;
  net: bigint;
  priced: PricedMargin | null;
  /** net − priced margin. */
  deviation: bigint | null;
  /** deviation as basis points of N, to 2 decimals. */
  deviationBps: number | null;
  toleranceMinor: bigint;
  pass: boolean | null;
}

export function pricedMargin(lock: AttributedLock): PricedMargin | null {
  if (!lock.quote) return null;
  const n = lock.usdcNotional;
  const f = lock.quote.forward;
  const gap = lock.side === "sell_base" ? f - lock.rate : lock.rate - f;
  const spread = divNearest(n * gap, f);
  const hedgeCost = divNearest(n * signedWadOf(lock.quote.hedgeCostBps), 10_000n * WAD);
  return { fee: lock.fee, spread, hedgeCost, total: lock.fee + spread - hedgeCost };
}

/** The pool's side of the lock marked at `mid`, rounded against the book (as lockMark). */
export function lockPnlAt(
  lock: Pick<AttributedLock, "side" | "usdcNotional" | "eurcAmount">,
  mid: bigint,
) {
  const num = lock.eurcAmount * WAD;
  return lock.side === "sell_base"
    ? lock.usdcNotional + floorDiv(-num, mid)
    : floorDiv(num, mid) - lock.usdcNotional;
}

/** The lock's hedge slice, USDC minor units: its EURC leg at the entry fill, rounded down as the hedger sizes it. */
export function sliceSize(lock: Pick<AttributedLock, "eurcAmount">, entry: bigint): bigint {
  return (lock.eurcAmount * WAD) / entry;
}

/** The hedge slice for the lock (its EURC leg, against the lock) opened at `entry`, valued at `at`. */
export function hedgePnlAt(
  lock: Pick<AttributedLock, "side" | "eurcAmount">,
  entry: bigint,
  at: bigint,
) {
  const q = sliceSize(lock, entry);
  return lock.side === "sell_base"
    ? floorDiv(q * (entry - at), at)
    : floorDiv(q * (at - entry), at);
}

/** The slice's share of an order's fee (fees are recorded as paid, positive). */
function feeShare(leg: HedgeLeg | null, n: bigint): bigint {
  if (!leg || leg.filled === 0n) return 0n;
  return -divNearest(leg.fee * (n < leg.filled ? n : leg.filled), leg.filled);
}

export function attribute(input: AttributionInput): LockAttribution {
  const { lock, entry, exit, markMid, funding } = input;
  const n = lock.usdcNotional;
  const lockPnl = lockPnlAt(lock, markMid);
  const hedgePnl = entry ? hedgePnlAt(lock, entry.rate, exit?.rate ?? markMid) : 0n;
  const q = entry ? sliceSize(lock, entry.rate) : 0n;
  const venueFees = feeShare(entry, q) + feeShare(exit, q);
  const net = lock.fee + lockPnl + hedgePnl + venueFees + funding;
  const priced = pricedMargin(lock);
  const deviation = priced ? net - priced.total : null;
  const toleranceMinor = (n * TOLERANCE_BPS) / 10_000n;
  return {
    lockKey: lock.key,
    side: lock.side,
    usdcNotional: n,
    rate: lock.rate,
    entryRate: entry?.rate ?? null,
    exitRate: exit?.rate ?? null,
    markMid,
    fee: lock.fee,
    lockPnl,
    hedgePnl,
    venueFees,
    funding,
    net,
    priced,
    deviation,
    deviationBps: deviation === null ? null : Number(divNearest(deviation * 1_000_000n, n)) / 100,
    toleranceMinor,
    pass: deviation === null ? null : (deviation < 0n ? -deviation : deviation) <= toleranceMinor,
  };
}

/** One point of a lock's P&L path: the lock and its hedge slice marked at `mid`. */
export interface PathPoint {
  /** Seconds since the lock opened. */
  t: number;
  eurMoveBps: number;
  mid: bigint;
  lockPnl: bigint;
  hedgePnl: bigint;
  /** fee + lock + hedge + venue fees + funding so far. */
  net: bigint;
}

/** Mark the lock and its open hedge slice at `mid` (the entry fee already paid). */
export function markAt(
  lock: AttributedLock,
  entry: HedgeLeg | null,
  mid: bigint,
  extra: { t: number; eurMoveBps: number; funding?: bigint },
): PathPoint {
  const lockPnl = lockPnlAt(lock, mid);
  const hedgePnl = entry ? hedgePnlAt(lock, entry.rate, mid) : 0n;
  return {
    t: extra.t,
    eurMoveBps: extra.eurMoveBps,
    mid,
    lockPnl,
    hedgePnl,
    net:
      lock.fee +
      lockPnl +
      hedgePnl +
      feeShare(entry, entry ? sliceSize(lock, entry.rate) : 0n) +
      (extra.funding ?? 0n),
  };
}

/** JSON-safe copy: bigints as decimal strings. */
export function plain<T>(v: T): unknown {
  return JSON.parse(
    JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x)),
  );
}

/**
 * Quote maths for Certa Stock Locks. Every product is priced off the B20 NAV: the
 * total-return value of one whole B20 token (share price × corporate-action multiplier), so
 * dividends are already in it and the forward carries no dividend deduction.
 *
 *   Forward        strike = NAV × (1 + r × T), moved against the customer by the spread.
 *   Earnings lock  a forward (or collar) across an earnings release: deposit and fee cover
 *                  the release's typical one-day move.
 *   Collar         zero-cost: the customer picks how far from the forward the protected
 *                  strike sits; the other strike is solved with Black's model so the call
 *                  and the put cost the same, less the spread.
 *
 * Amounts the contract checks are computed in bigint exactly as StockLockManager does.
 */
import type { Direction, Product } from "./abi.js";
import { blackCall, blackPut, solve } from "./black.js";
import { marketState, type MarketState } from "./market-hours.js";
import type { Stock } from "./stocks.js";

export const WAD = 10n ** 18n;
export const SHARE = 10n ** 8n; // B20 tokens and share counts use 8 decimals
const BPS = 10_000n;
const TO_USDC = 10n ** 20n;
const YEAR_SECONDS = 365 * 86_400;

/** On-chain bounds (DeployStockLocks: StockLockManager.Params and RiskManager.Limits). */
export const LIMITS = {
  minTenorSeconds: 86_400,
  maxTenorSeconds: 365 * 86_400,
  minDepositBps: 1000n,
  maxDepositBps: 3000n,
  maxFeeBps: 150n,
  maxQuoteDeviationBps: 800n,
  maxCollarBandBps: 4000n,
  minNotional: 10_000_000n, // 10 USDC
  maxNotional: 25_000_000_000n, // 25,000 USDC (RiskManager maxPerLock)
  maxStalenessSeconds: 4 * 86_400,
} as const;

/** USD cost of carry (demo assumption, a T-bill-like rate). */
export const USD_RATE = 0.045;
/** Base spread on every quote, in bps, before the market-hours widening. */
export const BASE_SPREAD_BPS = 10;
/** Seconds a signed quote stays valid. */
export const QUOTE_TTL = 120;
/** A maturity must be at least this far past the minimum tenor when the quote is signed. */
export const MATURITY_BUFFER = 300;
/** Collar protection, as a fraction of the forward: 2% to 30%. */
export const COLLAR_PROTECTION = { min: 0.02, max: 0.3 } as const;

export interface PricingInput {
  product: Product;
  direction: Direction;
  stock: Stock;
  /** Shares of the underlying, 8 decimals (1e8 = one share). */
  shares: bigint;
  /** NAV per whole B20 token, 18 decimals. */
  nav: bigint;
  /** The token's corporate-action multiplier, 18 decimals. */
  multiplier: bigint;
  /** When the NAV feed last updated (unix seconds). */
  navUpdatedAt: number;
  /** The registry's corporate-action pause. */
  oraclePaused: boolean;
  /** Unix seconds. */
  maturity: number;
  /** Earnings release time (unix seconds), earnings locks only. */
  eventTime?: number;
  /** Collar (or banded earnings lock): distance of the protected strike from the forward. */
  protection?: number;
  /** Unix milliseconds. */
  nowMs: number;
}

export interface QuoteTerms {
  market: MarketState;
  quantity: bigint;
  usdcNotional: bigint;
  forward: bigint;
  lowerStrike: bigint;
  upperStrike: bigint;
  spreadBps: number;
  depositBps: bigint;
  deposit: bigint;
  feeBps: bigint;
  fee: bigint;
  eventTime: bigint;
  maturity: bigint;
  expiry: bigint;
}

export class QuoteError extends Error {
  override name = "QuoteError";
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const clampBig = (v: bigint, lo: bigint, hi: bigint) => (v < lo ? lo : v > hi ? hi : v);
const toWad = (x: number) => BigInt(Math.round(x * 1e6)) * 10n ** 12n;
const fromWad = (x: bigint) => Number(x / 10n ** 12n) / 1e6;

export function priceQuote(q: PricingInput): QuoteTerms {
  const now = Math.floor(q.nowMs / 1000);
  if (q.oraclePaused) {
    throw new QuoteError(`${q.stock.symbol} is paused for a corporate action. Try again later.`);
  }
  if (q.nav <= 0n || q.multiplier <= 0n) throw new QuoteError("No price for this stock right now.");
  if (now - q.navUpdatedAt > LIMITS.maxStalenessSeconds) {
    throw new QuoteError(`The ${q.stock.symbol} price is too old to quote. Quotes are paused.`);
  }

  const tenor = q.maturity - now;
  if (tenor < LIMITS.minTenorSeconds + MATURITY_BUFFER || tenor > LIMITS.maxTenorSeconds) {
    throw new QuoteError("Pick a maturity between tomorrow and one year from now.");
  }
  let eventTime = 0n;
  if (q.product === "earnings") {
    if (q.eventTime === undefined || q.eventTime <= now + 60 || q.eventTime >= q.maturity) {
      throw new QuoteError("The earnings release must fall between now and the maturity.");
    }
    eventTime = BigInt(q.eventTime);
  }

  const market = marketState(q.nowMs);
  const quantity = (q.shares * WAD) / q.multiplier;
  if (quantity === 0n) throw new QuoteError("Lock at least a millionth of a share.");
  const usdcNotional = (quantity * q.nav) / TO_USDC;
  const maxNotional = (LIMITS.maxNotional * BigInt(Math.round(market.sizeFactor * 100))) / 100n;
  if (usdcNotional < LIMITS.minNotional) throw new QuoteError("Lock at least 10 USDC of stock.");
  if (usdcNotional > maxNotional) {
    throw new QuoteError(
      `Lock at most ${(Number(maxNotional) / 1e6).toLocaleString("en-US")} USDC of stock ` +
        `(${market.label.toLowerCase()}).`,
    );
  }

  const years = tenor / YEAR_SECONDS;
  const carryBps = BigInt(Math.round(USD_RATE * years * 10_000));
  const forward = (q.nav * (BPS + carryBps)) / BPS;
  const spreadBps = BASE_SPREAD_BPS + market.spreadBps;
  const eventMove = q.product === "earnings" ? q.stock.earningsMove : 0;
  const banded = q.product === "collar" || (q.product === "earnings" && q.protection !== undefined);

  let lowerStrike: bigint;
  let upperStrike: bigint;
  if (banded) {
    [lowerStrike, upperStrike] = collarStrikes(q, forward, years, spreadBps, eventMove);
  } else {
    const sign = q.direction === "long" ? 1n : -1n;
    lowerStrike = upperStrike = (forward * (BPS + sign * BigInt(spreadBps))) / BPS;
    const dev = lowerStrike > q.nav ? lowerStrike - q.nav : q.nav - lowerStrike;
    if (dev * BPS > q.nav * LIMITS.maxQuoteDeviationBps) {
      throw new QuoteError("That maturity is too far out to quote right now.");
    }
  }

  // Deposit: the move the stock could make over the lock (vol × √T, plus the earnings move),
  // within the on-chain 10–30% of the notional.
  const movePct = q.stock.vol * Math.sqrt(years) + eventMove;
  const depositBps = clampBig(
    BigInt(Math.ceil(movePct * 10_000)),
    LIMITS.minDepositBps,
    LIMITS.maxDepositBps,
  );
  const deposit = clampBig(
    ceilDiv(usdcNotional * depositBps, BPS),
    ceilDiv(usdcNotional * LIMITS.minDepositBps, BPS),
    (usdcNotional * LIMITS.maxDepositBps) / BPS,
  );
  const feeBps = clampBig(
    25n + BigInt(Math.round(25 * years)) + BigInt(Math.round(eventMove * 250)),
    0n,
    LIMITS.maxFeeBps,
  );
  const fee = (usdcNotional * feeBps) / BPS;

  return {
    market,
    quantity,
    usdcNotional,
    forward,
    lowerStrike,
    upperStrike,
    spreadBps,
    depositBps,
    deposit,
    feeBps,
    fee,
    eventTime,
    maturity: BigInt(q.maturity),
    expiry: BigInt(now + QUOTE_TTL),
  };
}

/**
 * Zero-cost collar strikes. Long (a buyer capping the price they pay): the cap sits
 * `protection` above the forward and the floor is solved so the put the customer sells
 * is worth the call they get, plus the spread. Short (a holder protecting a sale): the floor
 * sits `protection` below the forward and the cap is solved the same way.
 */
function collarStrikes(
  q: PricingInput,
  forwardWad: bigint,
  years: number,
  spreadBps: number,
  eventMove: number,
): [bigint, bigint] {
  const p = q.protection ?? 0.1;
  if (!(p >= COLLAR_PROTECTION.min && p <= COLLAR_PROTECTION.max)) {
    throw new QuoteError("Pick a collar width between 2% and 30%.");
  }
  const f = fromWad(forwardWad);
  const nav = fromWad(q.nav);
  // An earnings release adds its move to the variance over the lock.
  const vol = Math.sqrt(q.stock.vol ** 2 + (eventMove * eventMove) / years);
  const edge = (f * spreadBps) / 10_000;
  const band = Number(LIMITS.maxCollarBandBps) / 10_000;
  const lowest = nav * (1 - band) * 1.001;
  const highest = nav * (1 + band) * 0.999;

  let lower: number;
  let upper: number;
  if (q.direction === "long") {
    upper = f * (1 + p);
    const target = blackCall(f, upper, vol, years) + edge;
    lower = solve((k) => blackPut(f, k, vol, years), target, lowest, f);
  } else {
    lower = f * (1 - p);
    const target = blackPut(f, lower, vol, years) + edge;
    upper = solve((k) => blackCall(f, k, vol, years), target, f, highest);
  }
  if (lower <= lowest * 1.0001 || upper >= highest * 0.9999 || lower >= upper) {
    throw new QuoteError("That collar is too wide for this stock and date. Narrow it.");
  }
  return [toWad(lower), toWad(upper)];
}

/** Per-share price for a per-token NAV or strike: NAV ÷ multiplier. */
export function perShare(navWad: bigint, multiplier: bigint): bigint {
  return (navWad * WAD) / multiplier;
}

/** USDC a lock pays (positive) or costs (negative) at a settlement NAV: the contract's payoff. */
export function payoff(
  direction: Direction,
  quantity: bigint,
  lowerStrike: bigint,
  upperStrike: bigint,
  nav: bigint,
): bigint {
  const clamped = nav < lowerStrike ? lowerStrike : nav > upperStrike ? upperStrike : nav;
  const longGains = nav >= clamped;
  const diff = longGains ? nav - clamped : clamped - nav;
  const holderGains = (direction === "long") === longGains;
  const amount = holderGains ? (quantity * diff) / TO_USDC : ceilDiv(quantity * diff, TO_USDC);
  return holderGains ? amount : -amount;
}

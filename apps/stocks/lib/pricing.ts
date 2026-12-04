/**
 * Quote maths for a stock lock: a forward on a tokenized stock, priced off the oracle's mid.
 * Pure bigint arithmetic so the signed amounts match LockManager's checks to the unit.
 *
 * - rate: shares per USDC, 18 decimals (LockManager's quote-per-base). The oracle mid is the
 *   spot rate; the forward adds the cost of carry, (USD rate − dividend yield) × years.
 * - deposit: the stock's volatility over the tenor (vol × √years), kept within the on-chain
 *   bounds of 10–30% of the USDC notional.
 * - fee: 0.25% plus 0.25% a year, at most the on-chain 1%.
 */
export const WAD = 10n ** 18n;
const BPS = 10_000n;
const DAY = 86_400n;
const YEAR_DAYS = 365;

/** On-chain bounds from DeployStocks (LockManager.Params). */
export const LIMITS = {
  minDepositBps: 1000n,
  maxDepositBps: 3000n,
  maxFeeBps: 100n,
  maxQuoteDeviationBps: 800n,
  minDays: 1,
  maxDays: 365,
  minNotional: 10_000_000n, // 10 USDC
  maxNotional: 10_000_000_000n, // 10,000 USDC (RiskManager maxPerLock)
} as const;

/** USD cost of carry the forward uses (demo assumption, a T-bill-like rate). */
export const USD_RATE = 0.045;
/** Seconds added to a maturity under a year, so a quote signed now is still above the
 *  1-day minimum tenor when the wallet sends it (quotes expire after 120 s). */
export const MATURITY_BUFFER = 300n;
export const QUOTE_TTL = 120n;

export type Side = "buy" | "sell";

export interface QuoteInput {
  side: Side;
  /** USDC minor units: paid at maturity (buy) or received (sell). */
  usdcNotional: bigint;
  days: number;
  /** Oracle mid: shares per USDC, 18 decimals. */
  midRate: bigint;
  vol: number;
  dividendYield: number;
  /** Unix seconds. */
  now: bigint;
}

export interface QuoteTerms {
  spotPrice: bigint; // USD per share, 18 decimals
  forwardPrice: bigint; // USD per share, 18 decimals
  carryBps: bigint;
  rate: bigint;
  shares: bigint; // stock token minor units (6 decimals)
  deliverAmount: bigint;
  receiveAmount: bigint;
  depositBps: bigint;
  deposit: bigint;
  feeBps: bigint;
  fee: bigint;
  maturity: bigint;
  expiry: bigint;
}

export class QuoteError extends Error {
  override name = "QuoteError";
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export function priceQuote(q: QuoteInput): QuoteTerms {
  if (!Number.isInteger(q.days) || q.days < LIMITS.minDays || q.days > LIMITS.maxDays) {
    throw new QuoteError(`Pick a date between 1 and ${LIMITS.maxDays} days from today.`);
  }
  if (q.usdcNotional < LIMITS.minNotional || q.usdcNotional > LIMITS.maxNotional) {
    throw new QuoteError("Lock between 10 and 10,000 USDC.");
  }
  if (q.midRate <= 0n) throw new QuoteError("No price for this stock right now.");

  const years = q.days / YEAR_DAYS;
  const carryBps = BigInt(Math.round((USD_RATE - q.dividendYield) * years * 10_000));
  const spotPrice = (WAD * WAD) / q.midRate;
  const forwardPrice = (spotPrice * (BPS + carryBps)) / BPS;
  const rate = (WAD * WAD) / forwardPrice;
  const shares = (q.usdcNotional * rate) / WAD;
  if (shares === 0n) throw new QuoteError("That amount buys less than one millionth of a share.");

  const depositBps = clamp(
    BigInt(Math.ceil(q.vol * Math.sqrt(years) * 10_000)),
    LIMITS.minDepositBps,
    LIMITS.maxDepositBps,
  );
  const deposit = min(
    ceilDiv(q.usdcNotional * depositBps, BPS),
    (q.usdcNotional * LIMITS.maxDepositBps) / BPS,
  );
  const feeBps = min(25n + BigInt(Math.round(25 * years)), LIMITS.maxFeeBps);
  const fee = (q.usdcNotional * feeBps) / BPS;

  const maturity = q.now + BigInt(q.days) * DAY + (q.days < LIMITS.maxDays ? MATURITY_BUFFER : 0n);
  return {
    spotPrice,
    forwardPrice,
    carryBps,
    rate,
    shares,
    deliverAmount: q.side === "buy" ? q.usdcNotional : shares,
    receiveAmount: q.side === "buy" ? shares : q.usdcNotional,
    depositBps,
    deposit,
    feeBps,
    fee,
    maturity,
    expiry: q.now + QUOTE_TTL,
  };
}

/** Days from `now` to the start of `isoDate` (YYYY-MM-DD, UTC), rounded up. */
export function daysUntil(isoDate: string, nowMs: number): number {
  const at = Date.parse(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(at)) return Number.NaN;
  return Math.ceil((at - nowMs) / 86_400_000);
}

/** Fixed-point value with `decimals` decimals, rounded to `places`, with thousands commas. */
export function formatUnits(value: bigint, decimals: number, places: number): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const scale = 10n ** BigInt(decimals);
  const factor = 10n ** BigInt(places);
  const rounded = (abs * factor + scale / 2n) / scale;
  const whole = (rounded / factor).toLocaleString("en-US");
  const frac = places > 0 ? "." + (rounded % factor).toString().padStart(places, "0") : "";
  return `${neg ? "-" : ""}${whole}${frac}`;
}

function clamp(v: bigint, lo: bigint, hi: bigint): bigint {
  return v < lo ? lo : v > hi ? hi : v;
}

function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

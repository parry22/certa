/**
 * Exact money and FX-rate arithmetic for WeaveOS.
 *
 * Amounts are bigint minor units (6 decimals for USDC and EURC on Arc, matching the
 * ERC-20 interface — never the 18-decimal native gas view). Rates are bigint fixed-point
 * with 18 decimals. Nothing here ever touches a JavaScript number.
 */

export const ASSETS = {
  USDC: { code: "USDC", decimals: 6, symbol: "$", fiat: "USD" },
  EURC: { code: "EURC", decimals: 6, symbol: "€", fiat: "EUR" },
} as const;

export type AssetCode = keyof typeof ASSETS;

export interface Money {
  readonly minor: bigint;
  readonly currency: AssetCode;
}

/** 1 `base` = scaled / 10^RATE_DECIMALS `quote`. */
export interface Rate {
  readonly scaled: bigint;
  readonly base: AssetCode;
  readonly quote: AssetCode;
}

export const RATE_DECIMALS = 18;
const RATE_SCALE = 10n ** BigInt(RATE_DECIMALS);

/**
 * How to resolve a result that falls between two representable values.
 * - "floor" / "ceil": toward -infinity / +infinity.
 * - "halfEven": nearest, ties to the even neighbour (banker's rounding).
 * - "halfUp": nearest, ties away from zero (1.5 → 2, -1.5 → -2).
 */
export type RoundingMode = "floor" | "ceil" | "halfEven" | "halfUp";

export class MoneyError extends Error {
  override name = "MoneyError";
}

function assertAsset(code: string): asserts code is AssetCode {
  // Own keys only: `in` would also accept inherited names like "toString" or "__proto__".
  if (typeof code !== "string" || !Object.hasOwn(ASSETS, code))
    throw new MoneyError(`Unknown asset: ${code}`);
}

export function money(minor: bigint, currency: AssetCode): Money {
  if (typeof minor !== "bigint") throw new MoneyError("Money amounts must be bigint minor units");
  assertAsset(currency);
  return Object.freeze({ minor, currency });
}

const DECIMAL_RE = /^(-)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/;

/** Parse a decimal string into an exact scaled integer with `decimals` places. */
function parseDecimal(input: string, decimals: number, what: string): bigint {
  const match = DECIMAL_RE.exec(input.trim());
  if (!match || input.trim() === "") throw new MoneyError(`Invalid ${what}: "${input}"`);
  const [, sign, whole = "0", frac = ""] = match;
  if (frac.length > decimals) {
    throw new MoneyError(`Too much precision for ${what}: "${input}" (max ${decimals} decimals)`);
  }
  const digits = whole.replaceAll(",", "") + frac.padEnd(decimals, "0");
  const value = BigInt(digits);
  return sign ? -value : value;
}

/** Parse a human decimal amount, e.g. "1,234.56". Rejects excess precision. */
export function parseMoney(input: string, currency: AssetCode): Money {
  assertAsset(currency);
  return money(parseDecimal(input, ASSETS[currency].decimals, "amount"), currency);
}

const MINOR_RE = /^-?\d+$/;

/** API wire format: amounts are integer strings in minor units. */
export function fromMinorString(input: string, currency: AssetCode): Money {
  if (!MINOR_RE.test(input)) throw new MoneyError(`Invalid minor-unit amount: "${input}"`);
  return money(BigInt(input), currency);
}

export function toMinorString(m: Money): string {
  return m.minor.toString();
}

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new MoneyError(`Currency mismatch: cannot combine ${a.currency} and ${b.currency}`);
  }
}

export function addMoney(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.minor + b.minor, a.currency);
}

export function subMoney(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.minor - b.minor, a.currency);
}

export function compareMoney(a: Money, b: Money): -1 | 0 | 1 {
  sameCurrency(a, b);
  return a.minor < b.minor ? -1 : a.minor > b.minor ? 1 : 0;
}

/** Integer division with an explicit rounding mode. `den` must be positive. */
export function divRound(num: bigint, den: bigint, mode: RoundingMode): bigint {
  if (den <= 0n) throw new MoneyError("Divisor must be positive");
  const q = num / den; // truncates toward zero
  const r = num % den;
  if (r === 0n) return q;
  const floor = num < 0n ? q - 1n : q;
  switch (mode) {
    case "floor":
      return floor;
    case "ceil":
      return floor + 1n;
    case "halfEven": {
      const rem = num - floor * den; // 0 < rem < den
      const twice = rem * 2n;
      if (twice < den) return floor;
      if (twice > den) return floor + 1n;
      return floor % 2n === 0n ? floor : floor + 1n;
    }
    case "halfUp": {
      const rem = num - floor * den; // 0 < rem < den
      const twice = rem * 2n;
      if (twice < den) return floor;
      if (twice > den) return floor + 1n;
      return num < 0n ? floor : floor + 1n; // tie: away from zero
    }
  }
}

/** Basis points of an amount (30n = 0.30%). */
export function applyBps(m: Money, bps: bigint, mode: RoundingMode): Money {
  return money(divRound(m.minor * bps, 10_000n, mode), m.currency);
}

export function parseRate(input: string, base: AssetCode, quote: AssetCode): Rate {
  assertAsset(base);
  assertAsset(quote);
  const scaled = parseDecimal(input, RATE_DECIMALS, "rate");
  if (scaled <= 0n) throw new MoneyError(`Rate must be positive: "${input}"`);
  return Object.freeze({ scaled, base, quote });
}

/**
 * Display a rate with at most `maxDecimals` decimals (trailing zeros dropped).
 * Rounds half-up by default (1.08995 at 4 dp → "1.09", 1.08999 → "1.09"), so the
 * shown rate is the nearest one rather than a truncation; pass `mode` to override.
 */
export function formatRate(
  r: Rate,
  maxDecimals = RATE_DECIMALS,
  mode: RoundingMode = "halfUp",
): string {
  if (!Number.isInteger(maxDecimals) || maxDecimals < 0 || maxDecimals > RATE_DECIMALS) {
    throw new MoneyError(`maxDecimals must be an integer from 0 to ${RATE_DECIMALS}`);
  }
  const unit = 10n ** BigInt(maxDecimals);
  const rounded = divRound(r.scaled, 10n ** BigInt(RATE_DECIMALS - maxDecimals), mode);
  const whole = rounded / unit;
  const frac =
    maxDecimals === 0
      ? ""
      : (rounded % unit).toString().padStart(maxDecimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** Convert `m` (in rate.base) into rate.quote with an explicit rounding mode. */
export function convert(m: Money, rate: Rate, mode: RoundingMode): Money {
  if (m.currency !== rate.base) {
    throw new MoneyError(`Currency mismatch: rate is for ${rate.base}, amount is ${m.currency}`);
  }
  const fromDec = BigInt(ASSETS[rate.base].decimals);
  const toDec = BigInt(ASSETS[rate.quote].decimals);
  const num = m.minor * rate.scaled * 10n ** toDec;
  const den = RATE_SCALE * 10n ** fromDec;
  return money(divRound(num, den, mode), rate.quote);
}

export interface FormatOptions {
  /** "symbol" → "€9,180.00", "code" → "9,180.00 EURC". */
  display?: "symbol" | "code";
}

/** Display format: always two decimals, thousands separators, half-even rounding. */
export function formatMoney(m: Money, opts: FormatOptions = {}): string {
  const asset = ASSETS[m.currency];
  const cents = divRound(
    m.minor < 0n ? -m.minor : m.minor,
    10n ** BigInt(asset.decimals - 2),
    "halfEven",
  );
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (cents % 100n).toString().padStart(2, "0");
  const sign = m.minor < 0n && cents !== 0n ? "-" : "";
  const body = `${whole}.${frac}`;
  return opts.display === "code" ? `${sign}${body} ${asset.code}` : `${sign}${asset.symbol}${body}`;
}

/**
 * 18-decimal fixed point ("WAD") helpers. Every pricing quantity is a bigint: rates in
 * quote-per-base, rates of interest and spreads as fractions (1 bp = 1e14), time in years.
 */
export const WAD = 10n ** 18n;
export const BP = 10n ** 14n; // one basis point as a WAD fraction
export const SECONDS_PER_YEAR = 365n * 24n * 3600n; // ACT/365

export type Rounding = "floor" | "ceil" | "halfUp" | "halfEven";

export class PricingMathError extends Error {}

/** num / den with an explicit rounding mode; den > 0; num ≥ 0. */
export function div(num: bigint, den: bigint, mode: Rounding): bigint {
  if (den <= 0n) throw new PricingMathError("division by a non-positive number");
  if (num < 0n) throw new PricingMathError("negative numerator");
  const q = num / den;
  const r = num % den;
  if (r === 0n) return q;
  switch (mode) {
    case "floor":
      return q;
    case "ceil":
      return q + 1n;
    case "halfUp":
      return r * 2n >= den ? q + 1n : q;
    case "halfEven":
      return r * 2n > den || (r * 2n === den && q % 2n === 1n) ? q + 1n : q;
  }
}

/** a × b / WAD. */
export function mul(a: bigint, b: bigint, mode: Rounding): bigint {
  return div(a * b, WAD, mode);
}

/** num / den for a numerator of either sign (den > 0): floor and ceil toward −∞ and +∞. */
export function signedDiv(num: bigint, den: bigint, mode: "floor" | "ceil"): bigint {
  if (den <= 0n) throw new PricingMathError("division by a non-positive number");
  if (num >= 0n) return div(num, den, mode);
  return -div(-num, den, mode === "floor" ? "ceil" : "floor");
}

/** a × b / WAD for factors of either sign, floor and ceil toward −∞ and +∞. */
export function signedMul(a: bigint, b: bigint, mode: "floor" | "ceil"): bigint {
  return signedDiv(a * b, WAD, mode);
}

/** Basis points of either sign (e.g. -150 or "0.5") → WAD fraction. */
export function signedBps(value: string | number | bigint): bigint {
  const s = String(value);
  return s.startsWith("-") ? -bps(s.slice(1)) : bps(s);
}

/** "0.0403" → 0.0403 as WAD. Non-negative decimals with at most 18 places. */
export function parseWad(input: string): bigint {
  if (!/^\d+(\.\d{1,18})?$/.test(input)) {
    throw new PricingMathError(`not a non-negative decimal: "${input}"`);
  }
  const [whole = "0", frac = ""] = input.split(".");
  return BigInt(whole) * WAD + BigInt(frac.padEnd(18, "0"));
}

/** Basis points (integer or decimal string such as "2" or "0.5") → WAD fraction. */
export function bps(value: string | number | bigint): bigint {
  return parseWad(String(value)) / 10_000n;
}

/** WAD → plain decimal string (trailing zeros dropped). */
export function formatWad(x: bigint, maxDecimals = 18): string {
  const neg = x < 0n;
  const a = neg ? -x : x;
  const unit = 10n ** BigInt(18 - maxDecimals);
  const r = div(a, unit, "halfUp");
  const s = (r / 10n ** BigInt(maxDecimals)).toString();
  const f = (r % 10n ** BigInt(maxDecimals))
    .toString()
    .padStart(maxDecimals, "0")
    .replace(/0+$/, "");
  return (neg ? "-" : "") + (f ? `${s}.${f}` : s);
}

/** Integer square root (floor): Newton's method from a power of two above the root. */
export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new PricingMathError("square root of a negative number");
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/** sqrt of a WAD number, as WAD (floor). */
export function sqrtWad(x: bigint): bigint {
  return isqrt(x * WAD);
}

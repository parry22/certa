/**
 * Exact money and FX-rate arithmetic for Certa.
 *
 * Amounts are bigint minor units (6 decimals for USDC and EURC on Arc, matching the
 * ERC-20 interface — never the 18-decimal native gas view). Rates are bigint fixed-point
 * with 18 decimals. Nothing here ever touches a JavaScript number.
 */
export const ASSETS = {
  USDC: { code: "USDC", decimals: 6, symbol: "$", fiat: "USD" },
  EURC: { code: "EURC", decimals: 6, symbol: "€", fiat: "EUR" },
};
export const RATE_DECIMALS = 18;
const RATE_SCALE = 10n ** BigInt(RATE_DECIMALS);
export class MoneyError extends Error {
  name = "MoneyError";
}
function assertAsset(code) {
  if (!(code in ASSETS)) throw new MoneyError(`Unknown asset: ${code}`);
}
export function money(minor, currency) {
  if (typeof minor !== "bigint") throw new MoneyError("Money amounts must be bigint minor units");
  assertAsset(currency);
  return Object.freeze({ minor, currency });
}
const DECIMAL_RE = /^(-)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/;
/** Parse a decimal string into an exact scaled integer with `decimals` places. */
function parseDecimal(input, decimals, what) {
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
export function parseMoney(input, currency) {
  assertAsset(currency);
  return money(parseDecimal(input, ASSETS[currency].decimals, "amount"), currency);
}
const MINOR_RE = /^-?\d+$/;
/** API wire format: amounts are integer strings in minor units. */
export function fromMinorString(input, currency) {
  if (!MINOR_RE.test(input)) throw new MoneyError(`Invalid minor-unit amount: "${input}"`);
  return money(BigInt(input), currency);
}
export function toMinorString(m) {
  return m.minor.toString();
}
function sameCurrency(a, b) {
  if (a.currency !== b.currency) {
    throw new MoneyError(`Currency mismatch: cannot combine ${a.currency} and ${b.currency}`);
  }
}
export function addMoney(a, b) {
  sameCurrency(a, b);
  return money(a.minor + b.minor, a.currency);
}
export function subMoney(a, b) {
  sameCurrency(a, b);
  return money(a.minor - b.minor, a.currency);
}
export function compareMoney(a, b) {
  sameCurrency(a, b);
  return a.minor < b.minor ? -1 : a.minor > b.minor ? 1 : 0;
}
/** Integer division with an explicit rounding mode. `den` must be positive. */
export function divRound(num, den, mode) {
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
  }
}
/** Basis points of an amount (30n = 0.30%). */
export function applyBps(m, bps, mode) {
  return money(divRound(m.minor * bps, 10000n, mode), m.currency);
}
export function parseRate(input, base, quote) {
  assertAsset(base);
  assertAsset(quote);
  const scaled = parseDecimal(input, RATE_DECIMALS, "rate");
  if (scaled <= 0n) throw new MoneyError(`Rate must be positive: "${input}"`);
  return Object.freeze({ scaled, base, quote });
}
export function formatRate(r, maxDecimals = RATE_DECIMALS) {
  const whole = r.scaled / RATE_SCALE;
  const frac = (r.scaled % RATE_SCALE)
    .toString()
    .padStart(RATE_DECIMALS, "0")
    .slice(0, maxDecimals)
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}
/** Convert `m` (in rate.base) into rate.quote with an explicit rounding mode. */
export function convert(m, rate, mode) {
  if (m.currency !== rate.base) {
    throw new MoneyError(`Currency mismatch: rate is for ${rate.base}, amount is ${m.currency}`);
  }
  const fromDec = BigInt(ASSETS[rate.base].decimals);
  const toDec = BigInt(ASSETS[rate.quote].decimals);
  const num = m.minor * rate.scaled * 10n ** toDec;
  const den = RATE_SCALE * 10n ** fromDec;
  return money(divRound(num, den, mode), rate.quote);
}
/** Display format: always two decimals, thousands separators, half-even rounding. */
export function formatMoney(m, opts = {}) {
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
//# sourceMappingURL=index.js.map

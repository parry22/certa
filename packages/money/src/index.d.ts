/**
 * Exact money and FX-rate arithmetic for Certa.
 *
 * Amounts are bigint minor units (6 decimals for USDC and EURC on Arc, matching the
 * ERC-20 interface — never the 18-decimal native gas view). Rates are bigint fixed-point
 * with 18 decimals. Nothing here ever touches a JavaScript number.
 */
export declare const ASSETS: {
  readonly USDC: {
    readonly code: "USDC";
    readonly decimals: 6;
    readonly symbol: "$";
    readonly fiat: "USD";
  };
  readonly EURC: {
    readonly code: "EURC";
    readonly decimals: 6;
    readonly symbol: "€";
    readonly fiat: "EUR";
  };
};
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
export declare const RATE_DECIMALS = 18;
export type RoundingMode = "floor" | "ceil" | "halfEven";
export declare class MoneyError extends Error {
  name: string;
}
export declare function money(minor: bigint, currency: AssetCode): Money;
/** Parse a human decimal amount, e.g. "1,234.56". Rejects excess precision. */
export declare function parseMoney(input: string, currency: AssetCode): Money;
/** API wire format: amounts are integer strings in minor units. */
export declare function fromMinorString(input: string, currency: AssetCode): Money;
export declare function toMinorString(m: Money): string;
export declare function addMoney(a: Money, b: Money): Money;
export declare function subMoney(a: Money, b: Money): Money;
export declare function compareMoney(a: Money, b: Money): -1 | 0 | 1;
/** Integer division with an explicit rounding mode. `den` must be positive. */
export declare function divRound(num: bigint, den: bigint, mode: RoundingMode): bigint;
/** Basis points of an amount (30n = 0.30%). */
export declare function applyBps(m: Money, bps: bigint, mode: RoundingMode): Money;
export declare function parseRate(input: string, base: AssetCode, quote: AssetCode): Rate;
export declare function formatRate(r: Rate, maxDecimals?: number): string;
/** Convert `m` (in rate.base) into rate.quote with an explicit rounding mode. */
export declare function convert(m: Money, rate: Rate, mode: RoundingMode): Money;
export interface FormatOptions {
  /** "symbol" → "€9,180.00", "code" → "9,180.00 EURC". */
  display?: "symbol" | "code";
}
/** Display format: always two decimals, thousands separators, half-even rounding. */
export declare function formatMoney(m: Money, opts?: FormatOptions): string;
//# sourceMappingURL=index.d.ts.map

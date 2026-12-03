import {
  applyBps,
  convert,
  fromMinorString,
  parseMoney,
  type Money,
  type Rate,
} from "@certa/money";
import type { SiteTerms } from "./terms";

/**
 * Indicative figures shown beside every rate on the site (brief rule: fee, deposit, maturity
 * date and counterparty). Pure and shared by the /api/indicative route and the calculators.
 * Money stays bigint (minor units) throughout; JSON carries it as decimal strings.
 */

export const FALLBACK_LABEL = "indicative, API unavailable, before forward points";
export const API_LABEL = "indicative";

export type IndicativeSource = "api" | "ecb";

export interface Indicative {
  source: IndicativeSource;
  label: string;
  /** EURC per USDC, 18-decimal fixed point, as a decimal string of the scaled integer. */
  rateScaled: string;
  /** USDC minor units delivered. */
  amount: string;
  /** EURC minor units received at maturity. */
  receiveAmount: string;
  /** USDC minor units, upfront fee. */
  fee: string;
  /** USDC minor units, escrow deposit. */
  deposit: string;
  feeBps: number;
  depositBps: number;
  tenorSeconds: number;
  /** ISO 8601 maturity. */
  maturity: string;
  counterparty: string;
}

/** Parse a USDC amount typed by a person ("25,000", "1000.5"); null when not positive. */
export function parseUsdc(input: string): Money | null {
  try {
    const m = parseMoney(input.replace(/,/g, "").trim() || "0", "USDC");
    return m.minor > 0n ? m : null;
  } catch {
    return null;
  }
}

/** Days ahead the home calculator accepts (W5), and its quick picks. */
export const MIN_DAYS = 1;
export const MAX_DAYS = 365;
export const QUICK_DAYS = [7, 30, 60] as const;

/** Whole days typed by a person, from 1 to 365; null for anything else. */
export function parseDays(input: string): number | null {
  const t = input.trim();
  if (!/^\d{1,3}$/.test(t)) return null;
  const d = Number(t);
  return d >= MIN_DAYS && d <= MAX_DAYS ? d : null;
}

/** Whole USDC (truncated) for app links that take an integer amount. */
export function wholeUsdc(m: Money): bigint {
  return m.minor / 1_000_000n;
}

export function quoteIndicative(args: {
  amount: Money;
  rate: Rate;
  tenorSeconds: number;
  nowMs: number;
  terms: Pick<SiteTerms, "feeBps" | "depositBps" | "counterparty">;
  source: IndicativeSource;
}): Indicative {
  const { amount, rate, tenorSeconds, nowMs, terms, source } = args;
  return {
    source,
    label: source === "api" ? API_LABEL : FALLBACK_LABEL,
    rateScaled: rate.scaled.toString(),
    amount: amount.minor.toString(),
    receiveAmount: convert(amount, rate, "floor").minor.toString(),
    fee: applyBps(amount, BigInt(terms.feeBps), "ceil").minor.toString(),
    deposit: applyBps(amount, BigInt(terms.depositBps), "ceil").minor.toString(),
    feeBps: terms.feeBps,
    depositBps: terms.depositBps,
    tenorSeconds,
    maturity: new Date(nowMs + tenorSeconds * 1000).toISOString(),
    counterparty: terms.counterparty,
  };
}

/** The money fields of an Indicative, back as Money values. */
export function indicativeMoney(i: Indicative): {
  amount: Money;
  receive: Money;
  fee: Money;
  deposit: Money;
} {
  return {
    amount: fromMinorString(i.amount, "USDC"),
    receive: fromMinorString(i.receiveAmount, "EURC"),
    fee: fromMinorString(i.fee, "USDC"),
    deposit: fromMinorString(i.deposit, "USDC"),
  };
}

/**
 * Cache bucket for a notional: rounded up to the next 5,000 USDC, so nearby amounts share
 * one upstream call (and price at the slightly larger size, never a better rate).
 */
export const BUCKET_MINOR = 5_000n * 1_000_000n;
export function amountBucket(m: Money): bigint {
  return ((m.minor + BUCKET_MINOR - 1n) / BUCKET_MINOR) * BUCKET_MINOR;
}

/** "Bps as percent": 30 → "0.30%", 500 → "5%". */
export function bpsPercent(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = String(bps % 100).padStart(2, "0");
  return bps % 100 === 0 ? `${whole}%` : `${whole}.${frac}%`;
}

/** A tenor in words: "1 hour", "72 hours", "365 days". */
export function tenorWords(seconds: number): string {
  if (seconds % 86400 === 0) {
    const d = seconds / 86400;
    return `${d} day${d === 1 ? "" : "s"}`;
  }
  const h = Math.round(seconds / 3600);
  return `${h} hour${h === 1 ? "" : "s"}`;
}

/** "3 Jan 2027" (UTC). */
export function maturityDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** "3 Jan 2027, 14:00 UTC" for tenors under two days, where the hour matters. */
export function maturityDateTime(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  return `${maturityDate(iso)}, ${time} UTC`;
}

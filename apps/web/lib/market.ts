import {
  convert,
  formatMoney,
  money,
  parseMoney,
  RATE_DECIMALS,
  subMoney,
  type Money,
  type Rate,
} from "@certa/money";
import snapshot from "../data/eurusd-ecb.json";
import type { SwingData } from "./swing-chart";

/**
 * Indicative market data for the landing page, from the committed ECB snapshot
 * (refresh with `node apps/web/scripts/fetch-ecb.mjs`). Not a quote: signed quotes come
 * from the pricing engine and include forward points, hedge cost and fees.
 */
export interface Observation {
  date: string;
  usdPerEur: string;
}

export const SOURCE = { name: snapshot.source, url: snapshot.sourceUrl };
const observations: Observation[] = snapshot.observations;

/** EURC per USDC (18-decimal fixed point) from a USD-per-EUR quote such as "1.0907". */
export function eurcPerUsdc(usdPerEur: string): Rate {
  const [whole = "0", frac = ""] = usdPerEur.split(".");
  const scaled = BigInt(whole + frac);
  const one = 10n ** BigInt(RATE_DECIMALS);
  return {
    scaled: (one * 10n ** BigInt(frac.length)) / scaled,
    base: "USDC",
    quote: "EURC",
  };
}

export function latest(): Observation {
  const last = observations.at(-1);
  if (!last) throw new Error("ECB snapshot is empty");
  return last;
}

/** The last reference rate of each month in the snapshot, oldest first. */
export interface MonthRate {
  month: string; // "2026-11"
  label: string; // "Nov 2026"
  rate: Rate;
}

export function monthlyRates(): MonthRate[] {
  const lastByMonth = new Map<string, Observation>();
  for (const o of observations) lastByMonth.set(o.date.slice(0, 7), o);
  return [...lastByMonth.entries()].map(([month, o]) => ({
    month,
    label: new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }),
    rate: eurcPerUsdc(o.usdPerEur),
  }));
}

/** What `usdc` was worth in EURC at each month's last reference rate. */
export interface MonthPoint {
  month: string; // "2026-11"
  label: string; // "Nov 2026"
  eurc: Money;
}

export function monthlyValueOf(usdc: Money): MonthPoint[] {
  return monthlyRates().map(({ month, label, rate }) => ({
    month,
    label,
    eurc: convert(usdc, rate, "floor"),
  }));
}

/** Highest and lowest EURC value of `usdc` across the snapshot's daily rates. */
export function swingOf(usdc: Money): {
  high: Observation & { eurc: Money };
  low: Observation & { eurc: Money };
  swing: Money;
} {
  const valued = observations.map((o) => ({
    ...o,
    eurc: convert(usdc, eurcPerUsdc(o.usdPerEur), "floor"),
  }));
  let high = valued[0]!;
  let low = valued[0]!;
  for (const v of valued) {
    if (v.eurc.minor > high.eurc.minor) high = v;
    if (v.eurc.minor < low.eurc.minor) low = v;
  }
  return { high, low, swing: subMoney(high.eurc, low.eurc) };
}

export const HUNDRED_K = parseMoney("100000", "USDC");

/**
 * The swing chart's inputs, as plain strings for a client component: month-end rates and the
 * rates of the best and worst day. Which day is best does not depend on the amount.
 */
export function swingData(): SwingData {
  const { high, low } = swingOf(HUNDRED_K);
  return {
    source: SOURCE.name,
    sourceUrl: SOURCE.url,
    months: monthlyRates().map((m) => ({ label: m.label, rateScaled: m.rate.scaled.toString() })),
    high: { date: high.date, rateScaled: eurcPerUsdc(high.usdPerEur).scaled.toString() },
    low: { date: low.date, rateScaled: eurcPerUsdc(low.usdPerEur).scaled.toString() },
  };
}

export function eur(m: Money, decimals = true): string {
  const s = formatMoney(m);
  return decimals ? s : s.replace(/\.\d{2}$/, "");
}

export { money };

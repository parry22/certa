import { convert, type Money } from "@certa/money";
import { eurcPerUsdc } from "./market";

/**
 * The home page's live hedge chart: real EURC/USDC prices (USDC per EURC) from Coinbase's
 * public exchange data, and what a lock made at any moment of the window would have fixed.
 * Pure: shared by /api/market (parsing) and the chart (values and geometry).
 */

export type RangeKey = "1h" | "24h" | "7d" | "30d";

export interface RangeSpec {
  key: RangeKey;
  label: string;
  /** Coinbase candle size in seconds (one of 60, 300, 900, 3600, 21600, 86400). */
  granularity: number;
  spanMs: number;
  /** How the chart names the lock made at the start of the window. */
  since: string;
}

export const RANGES: readonly RangeSpec[] = [
  { key: "1h", label: "1H", granularity: 60, spanMs: 3_600_000, since: "an hour ago" },
  { key: "24h", label: "24H", granularity: 300, spanMs: 86_400_000, since: "24 hours ago" },
  { key: "7d", label: "7D", granularity: 3_600, spanMs: 7 * 86_400_000, since: "7 days ago" },
  { key: "30d", label: "30D", granularity: 21_600, spanMs: 30 * 86_400_000, since: "30 days ago" },
];

export const DEFAULT_RANGE: RangeKey = "24h";

export function rangeOf(key: string | null | undefined): RangeSpec | null {
  return RANGES.find((r) => r.key === key) ?? null;
}

/** One price: epoch milliseconds and USDC per EURC as a plain decimal string. */
export interface PricePoint {
  t: number;
  price: string;
}

export interface MarketSeries {
  range: RangeKey;
  /** Where the prices come from, said under the chart. */
  source: string;
  sourceUrl: string;
  /** True for exchange prices that keep updating; false for the daily reference fallback. */
  live: boolean;
  points: PricePoint[];
}

export const COINBASE = {
  name: "Coinbase EURC/USDC",
  url: "https://exchange.coinbase.com/trade/EURC-USDC",
  candles: (granularity: number) =>
    `https://api.exchange.coinbase.com/products/EURC-USDC/candles?granularity=${granularity}`,
  ticker: "https://api.exchange.coinbase.com/products/EURC-USDC/ticker",
};

const DECIMAL = /^\d{1,3}(?:\.\d{1,18})?$/;
/** EURC has stayed well inside this band against USDC; anything else is a broken answer. */
const SANE = { low: 0.5, high: 2 };

/** A price as a plain decimal string, or null when it is not a sane EURC/USDC price. */
export function priceString(v: unknown): string | null {
  const s =
    typeof v === "number" && Number.isFinite(v)
      ? v.toFixed(8).replace(/0+$/, "").replace(/\.$/, "")
      : typeof v === "string"
        ? v.trim()
        : "";
  if (!DECIMAL.test(s)) return null;
  const n = Number(s);
  return n >= SANE.low && n <= SANE.high ? s : null;
}

/**
 * Coinbase candles ([time s, low, high, open, close, volume], newest first) to points, oldest
 * first, closes only, within `spanMs` of the newest. Malformed rows are skipped.
 */
export function parseCandles(body: unknown, spanMs: number): PricePoint[] {
  if (!Array.isArray(body)) return [];
  const points: PricePoint[] = [];
  for (const row of body) {
    if (!Array.isArray(row) || typeof row[0] !== "number") continue;
    const price = priceString(row[4]);
    if (price) points.push({ t: row[0] * 1000, price });
  }
  points.sort((a, b) => a.t - b.t);
  const newest = points.at(-1)?.t ?? 0;
  return points.filter((p) => p.t >= newest - spanMs);
}

/** Coinbase's ticker ({ price, time }) to one point; null when it is malformed. */
export function parseTicker(body: unknown): PricePoint | null {
  if (!body || typeof body !== "object") return null;
  const { price, time } = body as { price?: unknown; time?: unknown };
  const p = priceString(price);
  const t = typeof time === "string" ? Date.parse(time) : NaN;
  return p && Number.isFinite(t) ? { t, price: p } : null;
}

/**
 * Add a live tick to a series: it replaces the last point when it falls inside the last
 * candle, else it is appended. The window then drops what slid out of `spanMs`.
 */
export function withTick(points: PricePoint[], tick: PricePoint, spanMs: number): PricePoint[] {
  const last = points.at(-1);
  if (last && tick.t <= last.t) return points;
  const next = [...points, tick];
  const from = tick.t - spanMs;
  // Keep one point before the window so the line still starts at the left edge.
  const firstIn = next.findIndex((p) => p.t >= from);
  return firstIn > 1 ? next.slice(firstIn - 1) : next;
}

/** What `amount` USDC buys in EURC at one price (USDC per EURC), rounded down like a lock. */
export function eurcValue(amount: Money, price: string): Money {
  return convert(amount, eurcPerUsdc(price), "floor");
}

export interface HedgeView {
  /** EURC value of the amount at each point, unhedged. */
  values: Money[];
  /** The value fixed by a lock made at `lockIndex`. */
  locked: Money;
  /** The value unhedged at the newest point. */
  now: Money;
  /** locked − now, in EURC minor units: positive when the lock is ahead of the market. */
  diffMinor: bigint;
  /** Highest and lowest unhedged value after the lock: what the lock took out of play. */
  swingMinor: bigint;
}

/**
 * The chosen amount over the window, and a lock made at `lockIndex`. `lockPrice` is the price
 * the lock was made at when that point has since slid out of the window (a lock made live).
 */
export function hedgeView(
  amount: Money,
  points: PricePoint[],
  lockIndex: number,
  lockPrice?: string,
): HedgeView {
  const values = points.map((p) => eurcValue(amount, p.price));
  const i = Math.min(Math.max(0, lockIndex), values.length - 1);
  const locked = lockPrice ? eurcValue(amount, lockPrice) : values[i]!;
  const now = values.at(-1)!;
  let hi = locked.minor;
  let lo = locked.minor;
  for (const v of values.slice(i)) {
    if (v.minor > hi) hi = v.minor;
    if (v.minor < lo) lo = v.minor;
  }
  return { values, locked, now, diffMinor: locked.minor - now.minor, swingMinor: hi - lo };
}

export interface ChartBox {
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ChartGeometry {
  /** Pixel position of each point. */
  xy: { x: number; y: number }[];
  /** The unhedged value as a line. */
  line: string;
  /** Between the unhedged line and the locked value, from the lock onwards. */
  gap: string;
  lockX: number;
  lockY: number;
  /** Pixel y of a value in EURC minor units. */
  y: (minor: bigint) => number;
  /** Value labels for the axis: a few round EURC figures inside the range. */
  ticks: { minor: bigint; y: number }[];
}

/**
 * Geometry for the chart: time on x (the window from first to last point), EURC value on y,
 * padded so the line never touches the edges. Values stay bigint until the pixel step.
 */
export function chartGeometry(
  points: PricePoint[],
  view: HedgeView,
  lockIndex: number,
  box: ChartBox,
): ChartGeometry {
  const t0 = points[0]!.t;
  const t1 = Math.max(points.at(-1)!.t, t0 + 1);
  const minors = view.values.map((v) => v.minor);
  let hi = minors.reduce((a, b) => (b > a ? b : a), view.locked.minor);
  let lo = minors.reduce((a, b) => (b < a ? b : a), view.locked.minor);
  const span = hi - lo;
  // A flat market still gets a band, so the line sits mid-chart instead of on an edge.
  const pad = span > 0n ? span / 6n : view.locked.minor / 2000n + 1n;
  hi += pad;
  lo -= pad;
  const innerW = box.width - box.left - box.right;
  const innerH = box.height - box.top - box.bottom;
  const x = (t: number) => box.left + ((t - t0) / (t1 - t0)) * innerW;
  const y = (minor: bigint) => box.top + (Number(hi - minor) / Number(hi - lo)) * innerH;
  const xy = points.map((p, i) => ({ x: x(p.t), y: y(minors[i]!) }));
  const r = (n: number) => Math.round(n * 10) / 10;
  const line = xy.map((p, i) => `${i ? "L" : "M"}${r(p.x)} ${r(p.y)}`).join("");
  const li = Math.min(Math.max(0, lockIndex), xy.length - 1);
  const lockX = xy[li]!.x;
  const lockY = y(view.locked.minor);
  const after = xy.slice(li);
  const gap =
    after.length > 1
      ? `M${r(lockX)} ${r(lockY)}` +
        after.map((p) => `L${r(p.x)} ${r(p.y)}`).join("") +
        `L${r(after.at(-1)!.x)} ${r(lockY)}Z`
      : "";
  return { xy, line, gap, lockX, lockY, y, ticks: axisTicks(lo, hi, y) };
}

/** Three to five round values between lo and hi (EURC minor units). */
function axisTicks(lo: bigint, hi: bigint, y: (m: bigint) => number) {
  const span = hi - lo;
  const steps = [1n, 2n, 5n];
  let step = 0n;
  for (let mag = 1_000_000n; step === 0n; mag *= 10n) {
    step = steps.map((s) => s * mag).find((s) => span / s <= 4n) ?? 0n;
  }
  const ticks: { minor: bigint; y: number }[] = [];
  for (let m = ((lo + step - 1n) / step) * step; m <= hi; m += step) {
    ticks.push({ minor: m, y: y(m) });
  }
  return ticks;
}

/** Index of the point nearest to pixel x. */
export function nearestIndex(xy: { x: number }[], px: number): number {
  let best = 0;
  for (let i = 1; i < xy.length; i++) {
    if (Math.abs(xy[i]!.x - px) < Math.abs(xy[best]!.x - px)) best = i;
  }
  return best;
}

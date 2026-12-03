import { convert, subMoney, type Money, type Rate } from "@certa/money";

/**
 * The home calculator's 12-month unhedged swing chart (W5): what the chosen USDC amount was
 * worth in EURC at each month's last ECB reference rate, and the real swing between the
 * snapshot's best and worst day. Pure and client-safe: the server reads the committed ECB
 * snapshot (`swingData()` in lib/market.ts) and passes the rates in as strings, so the
 * snapshot itself never ships to the browser. Money stays bigint; only the SVG coordinates
 * are plain numbers.
 */

export interface SwingData {
  source: string;
  sourceUrl: string;
  /** Month-end rates, oldest first: EURC per USDC, 18-decimal scaled integer as a string. */
  months: { label: string; rateScaled: string }[];
  /** The days on which the amount was worth the most and the least EURC. */
  high: { date: string; rateScaled: string };
  low: { date: string; rateScaled: string };
}

export interface SwingChart {
  points: { label: string; eurc: Money; x: number; y: number }[];
  /** SVG path of the month-end line, and the same line closed down to the baseline. */
  line: string;
  area: string;
  /** Lowest and highest month-end values (the line's range). */
  monthLow: { label: string; eurc: Money };
  monthHigh: { label: string; eurc: Money };
  /** Best and worst day in the snapshot for this amount, and the difference: the swing. */
  dayHigh: { date: string; eurc: Money };
  dayLow: { date: string; eurc: Money };
  swing: Money;
}

const usdcToEurc = (scaled: string): Rate => ({
  scaled: BigInt(scaled),
  base: "USDC",
  quote: "EURC",
});

const round1 = (n: number) => Math.round(n * 10) / 10;

export function swingChart(
  amount: Money,
  data: SwingData,
  size: { width: number; height: number; pad: number } = { width: 600, height: 120, pad: 8 },
): SwingChart {
  const { width, height, pad } = size;
  const values = data.months.map((m) => ({
    label: m.label,
    eurc: convert(amount, usdcToEurc(m.rateScaled), "floor"),
  }));
  if (values.length === 0) throw new Error("swing chart needs at least one month");

  let monthLow = values[0]!;
  let monthHigh = values[0]!;
  for (const v of values) {
    if (v.eurc.minor < monthLow.eurc.minor) monthLow = v;
    if (v.eurc.minor > monthHigh.eurc.minor) monthHigh = v;
  }
  const range = monthHigh.eurc.minor - monthLow.eurc.minor;
  const inner = height - 2 * pad;
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  const points = values.map((v, i) => {
    // Share of the range below the top, to 1/10,000: exact bigint maths, then pixels.
    const share =
      range === 0n
        ? 0.5
        : Number(((monthHigh.eurc.minor - v.eurc.minor) * 10_000n) / range) / 10_000;
    return { ...v, x: round1(i * step), y: round1(pad + share * inner) };
  });
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
  const area = `${line} L ${points.at(-1)!.x} ${height} L 0 ${height} Z`;

  const dayHigh = {
    date: data.high.date,
    eurc: convert(amount, usdcToEurc(data.high.rateScaled), "floor"),
  };
  const dayLow = {
    date: data.low.date,
    eurc: convert(amount, usdcToEurc(data.low.rateScaled), "floor"),
  };
  return {
    points,
    line,
    area,
    monthLow,
    monthHigh,
    dayHigh,
    dayLow,
    swing: subMoney(dayHigh.eurc, dayLow.eurc),
  };
}

/** "14 Mar 2026" (UTC) from "2026-03-14". */
export function dayLabel(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

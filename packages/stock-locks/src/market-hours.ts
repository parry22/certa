/**
 * US equity market hours, as they matter for B20 NAV feeds. The Chainlink "Base Tokenized
 * Equities" feeds update 24/5 (Sunday 20:00 to Friday 20:00 New York time) and freeze over
 * weekends and NYSE holidays, so a quote's spread widens as the price gets less live:
 *
 *   regular    09:30–16:00 ET on a trading day      no widening
 *   extended   04:00–09:30 and 16:00–20:00          +15 bps
 *   overnight  20:00–04:00 between trading days     +30 bps
 *   closed     weekends and holidays (feed frozen)  +75 bps, smaller size
 *
 * Quotes pause outright when the registry pauses the oracle (a corporate action) or the feed
 * is older than the on-chain staleness limit.
 */
export type Session = "regular" | "extended" | "overnight" | "closed";

export interface MarketState {
  session: Session;
  /** Extra spread, in basis points, added against the customer. */
  spreadBps: number;
  /** Share of the normal size limit allowed in this session. */
  sizeFactor: number;
  label: string;
}

export const SESSION_POLICY: Record<Session, Omit<MarketState, "session">> = {
  regular: { spreadBps: 0, sizeFactor: 1, label: "Market open" },
  extended: { spreadBps: 15, sizeFactor: 1, label: "Extended hours: spread widened" },
  overnight: { spreadBps: 30, sizeFactor: 0.5, label: "Overnight session: spread widened" },
  closed: { spreadBps: 75, sizeFactor: 0.25, label: "Market closed: price frozen, spread widened" },
};

/** NYSE full-day holidays (nyse.com/markets/hours-calendars), New York dates. */
export const NYSE_HOLIDAYS: ReadonlySet<string> = new Set([
  "2026-01-01",
  "2026-01-19",
  "2026-02-16",
  "2026-04-03",
  "2026-05-25",
  "2026-06-19",
  "2026-07-03",
  "2026-09-07",
  "2026-11-26",
  "2026-12-25",
  "2027-01-01",
  "2027-01-18",
  "2027-02-15",
  "2027-03-26",
  "2027-05-31",
  "2027-06-18",
  "2027-07-05",
  "2027-09-06",
  "2027-11-25",
  "2027-12-24",
]);

const NY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  weekday: "short",
});

interface NyParts {
  date: string; // YYYY-MM-DD
  weekday: number; // 0 Sunday … 6 Saturday
  minutes: number; // minutes since New York midnight
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function nyParts(ms: number): NyParts {
  const p: Record<string, string> = {};
  for (const part of NY.formatToParts(new Date(ms))) p[part.type] = part.value;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    weekday: WEEKDAYS.indexOf(p.weekday ?? "Sun"),
    minutes: Number(p.hour) * 60 + Number(p.minute),
  };
}

export function isTradingDay(nyDate: string): boolean {
  const weekday = new Date(`${nyDate}T12:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !NYSE_HOLIDAYS.has(nyDate);
}

function addDays(nyDate: string, days: number): string {
  const d = new Date(`${nyDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function nextTradingDay(nyDate: string): string {
  let d = addDays(nyDate, 1);
  while (!isTradingDay(d)) d = addDays(d, 1);
  return d;
}

export function sessionAt(ms: number): Session {
  const { date, minutes } = nyParts(ms);
  const today = isTradingDay(date);
  if (today && minutes >= 9 * 60 + 30 && minutes < 16 * 60) return "regular";
  if (today && minutes >= 4 * 60 && minutes < 20 * 60) return "extended";
  // Overnight runs from 20:00 before a trading day to 04:00 on it.
  if (minutes >= 20 * 60 && isTradingDay(addDays(date, 1))) return "overnight";
  if (minutes < 4 * 60 && today) return "overnight";
  return "closed";
}

export function marketState(ms: number): MarketState {
  const session = sessionAt(ms);
  return { session, ...SESSION_POLICY[session] };
}

/** Unix ms of `hh:mm` New York time on `nyDate`, across daylight-saving changes. */
export function nyTimeToMs(nyDate: string, hh: number, mm: number): number {
  // New York is UTC-4 or UTC-5: try both and keep the one that reads back right.
  for (const offset of [4, 5]) {
    const ms = Date.parse(`${nyDate}T00:00:00Z`) + ((hh + offset) * 60 + mm) * 60_000;
    const p = nyParts(ms);
    if (p.date === nyDate && p.minutes === hh * 60 + mm) return ms;
  }
  throw new Error(`No ${hh}:${mm} on ${nyDate} in New York`);
}

/** A lock maturing on `nyDate` matures at that day's close: 16:00 New York time. */
export function closeOf(nyDate: string): number {
  return nyTimeToMs(nyDate, 16, 0);
}

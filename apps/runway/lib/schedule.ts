/**
 * Schedule batching: many payment dates, one lock each. Pure logic (no Next, no API), all
 * amounts bigint minor units.
 *
 * Idempotency: every lock request of a batch carries `deriveLockKey(batchId, row, generation)`.
 * Retrying a row whose outcome is unknown (network failure, 5xx, 429, key still in use) reuses
 * the same key and the same quote, so the API either replays the lock it already made or makes
 * it once. Only after the API has given a definite refusal (which it stores under that key)
 * does the row move to the next generation with a fresh quote. A retry never double-locks.
 */
import { parseMoney } from "@certa/money";
import { checkReference } from "./reference";

export const MAX_ROWS = 24;

export interface ScheduleRow {
  /** Stable React key for the row; not sent anywhere. */
  key: string;
  /** Calendar date, YYYY-MM-DD, in the user's time zone. */
  date: string;
  /** Hour of day 0–23, in the user's time zone. */
  hour: number;
  /** USDC as typed ("45,000" or "1200.50"). */
  amount: string;
  /** Sent as the lock's `reference` (trimmed; empty means none). */
  label: string;
}

export interface MonthlyPlan {
  /** Today, YYYY-MM-DD: the first payment falls after it. */
  today: string;
  /** Day of the month, 1–31; shorter months use their last day. */
  day: number;
  months: number;
  amount: string;
  hour: number;
  label: string;
}

export class ScheduleError extends Error {
  override name = "ScheduleError";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDate(date: string): { year: number; month: number; day: number } {
  const m = DATE_RE.exec(date);
  if (!m) throw new ScheduleError(`Not a date: "${date}"`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new ScheduleError(`Not a date: "${date}"`);
  }
  return { year, month, day };
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const pad = (n: number) => String(n).padStart(2, "0");
export const formatDate = (year: number, month: number, day: number) =>
  `${year}-${pad(month)}-${pad(day)}`;

/** "Jan 2027". */
export function monthLabel(year: number, month: number): string {
  return `${MONTHS[month - 1]} ${year}`;
}

/**
 * "Monthly on day N for M months, amount X": one row per month, the first after `today`.
 * Day 31 falls on the last day of shorter months.
 */
export function generateMonthly(plan: MonthlyPlan, makeKey: (i: number) => string): ScheduleRow[] {
  if (!Number.isInteger(plan.day) || plan.day < 1 || plan.day > 31) {
    throw new ScheduleError("Pick a day of the month from 1 to 31.");
  }
  if (!Number.isInteger(plan.months) || plan.months < 1 || plan.months > MAX_ROWS) {
    throw new ScheduleError(`Pick from 1 to ${MAX_ROWS} months.`);
  }
  if (!Number.isInteger(plan.hour) || plan.hour < 0 || plan.hour > 23) {
    throw new ScheduleError("Pick an hour from 0 to 23.");
  }
  parseUsdcAmount(plan.amount);
  const start = parseDate(plan.today);
  let year = start.year;
  let month = start.month;
  if (Math.min(plan.day, daysInMonth(year, month)) <= start.day) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  const rows: ScheduleRow[] = [];
  for (let i = 0; i < plan.months; i++) {
    const day = Math.min(plan.day, daysInMonth(year, month));
    const base = plan.label.trim() || "Payment";
    rows.push({
      key: makeKey(i),
      date: formatDate(year, month, day),
      hour: plan.hour,
      amount: plan.amount.trim(),
      label: `${base} · ${monthLabel(year, month)}`,
    });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return rows;
}

/** USDC as typed, in minor units. Positive, at most 6 decimals. */
export function parseUsdcAmount(input: string): bigint {
  let minor: bigint;
  try {
    minor = parseMoney(input.trim(), "USDC").minor;
  } catch {
    throw new ScheduleError(`"${input}" is not a USDC amount.`);
  }
  if (minor <= 0n) throw new ScheduleError("The amount must be above zero.");
  return minor;
}

export interface RowLimits {
  maxPerLockMinor: bigint;
  minTenorSeconds: number;
  maxTenorSeconds: number;
  nowMs: number;
  /** The instant of a row's date and hour (the browser's time zone in the app). */
  toEpochMs: (date: string, hour: number) => number;
}

/** Problems with each row, in plain words; an empty list means the row is fine. */
export function validateRows(rows: ScheduleRow[], l: RowLimits): string[][] {
  if (rows.length > MAX_ROWS) {
    return rows.map((_, i) => (i >= MAX_ROWS ? [`At most ${MAX_ROWS} rows per batch.`] : []));
  }
  return rows.map((r) => {
    const errors: string[] = [];
    try {
      const minor = parseUsdcAmount(r.amount);
      if (minor > l.maxPerLockMinor) {
        errors.push(
          `Above the ${(l.maxPerLockMinor / 1_000_000n).toString()} USDC per-lock limit.`,
        );
      }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
    try {
      parseDate(r.date);
      const seconds = Math.floor((l.toEpochMs(r.date, r.hour) - l.nowMs) / 1000);
      if (seconds < l.minTenorSeconds) {
        errors.push(`At least ${l.minTenorSeconds / 3600} hour(s) from now.`);
      } else if (seconds > l.maxTenorSeconds) {
        errors.push(`At most ${Math.floor(l.maxTenorSeconds / 86_400)} days from now.`);
      }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
    const ref = checkReference(r.label);
    if (!ref.ok) errors.push(ref.message);
    return errors;
  });
}

/** A row's label as the lock's `reference`: trimmed, or undefined when empty or not valid. */
export function rowReference(label: string): string | undefined {
  const ref = checkReference(label);
  return ref.ok ? ref.reference : undefined;
}

/** The amounts of one quoted or locked row, minor-unit strings as the API sends them. */
export interface QuotedLeg {
  side: "sell_base" | "buy_base";
  usdcNotional: string;
  deliverAmount: string;
  receiveAmount: string;
  fee: string;
  partnerMarkup: string;
  deposit: string;
}

export interface ScheduleTotals {
  rows: number;
  usdcNotional: bigint;
  deliver: { USDC: bigint; EURC: bigint };
  receive: { USDC: bigint; EURC: bigint };
  fee: bigint;
  deposit: bigint;
  /** Paid in USDC when the locks are created: deposits, fees and any partner markup. */
  upfront: bigint;
}

/** Which token each leg is in: sell_base delivers USDC and receives EURC; buy_base the reverse. */
export function legCurrencies(side: QuotedLeg["side"]) {
  return side === "sell_base"
    ? ({ deliver: "USDC", receive: "EURC" } as const)
    : ({ deliver: "EURC", receive: "USDC" } as const);
}

export function scheduleTotals(legs: QuotedLeg[]): ScheduleTotals {
  const t: ScheduleTotals = {
    rows: legs.length,
    usdcNotional: 0n,
    deliver: { USDC: 0n, EURC: 0n },
    receive: { USDC: 0n, EURC: 0n },
    fee: 0n,
    deposit: 0n,
    upfront: 0n,
  };
  for (const q of legs) {
    const c = legCurrencies(q.side);
    const fee = BigInt(q.fee);
    const markup = BigInt(q.partnerMarkup);
    const deposit = BigInt(q.deposit);
    t.usdcNotional += BigInt(q.usdcNotional);
    t.deliver[c.deliver] += BigInt(q.deliverAmount);
    t.receive[c.receive] += BigInt(q.receiveAmount);
    t.fee += fee + markup;
    t.deposit += deposit;
    t.upfront += fee + markup + deposit;
  }
  return t;
}

const BATCH_RE = /^[A-Za-z0-9-]{8,64}$/;

/**
 * The Idempotency-Key of one row's lock request: the batch, the row, and how many times the
 * row has been requoted after a definite refusal. Same inputs, same key.
 */
export function deriveLockKey(batchId: string, rowIndex: number, generation = 0): string {
  if (!BATCH_RE.test(batchId)) throw new ScheduleError("Batch ids are 8–64 letters, digits or -.");
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= MAX_ROWS) {
    throw new ScheduleError(`Row index must be 0–${MAX_ROWS - 1}.`);
  }
  if (!Number.isInteger(generation) || generation < 0) {
    throw new ScheduleError("Generation must be a whole number.");
  }
  return `runway-batch-${batchId}-row-${rowIndex}-g${generation}`;
}

/**
 * Whether the API might have done the work even though we saw a failure: then retry with the
 * same key (and quote) to learn the result, rather than requoting.
 */
export function isUnknownOutcomeCode(code: string): boolean {
  return [
    "NETWORK_ERROR",
    "TIMEOUT",
    "INTERNAL",
    "UNAVAILABLE",
    "HTTP_ERROR",
    "RATE_LIMITED",
    "IDEMPOTENCY_KEY_IN_USE",
    "UNEXPECTED",
  ].includes(code);
}

export type RowState =
  | { kind: "idle" }
  | { kind: "quoted" }
  | { kind: "locked"; lockId: string }
  | { kind: "failed"; code: string; unknown: boolean };

/** What "retry failed rows" does with each row. */
export function retryPlan(states: RowState[]): {
  /** Same key, same quote: the first attempt may have gone through. */
  resend: number[];
  /** Definitely not locked: next generation, fresh quote. */
  requote: number[];
} {
  const resend: number[] = [];
  const requote: number[] = [];
  states.forEach((s, i) => {
    if (s.kind !== "failed") return;
    (s.unknown ? resend : requote).push(i);
  });
  return { resend, requote };
}

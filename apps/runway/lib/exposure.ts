/**
 * The exposure map's sums (roadmap #9: what you hold, what you owe, and when). Pure, bigint
 * minor units.
 *
 * Each lock has two legs: sell_base delivers USDC and receives EURC; buy_base delivers EURC and
 * receives USDC. The map used to add every lock's USDC notional into one "open notional" and
 * every EURC leg into one "EURC locked", so a company with locks both ways saw payables and
 * receivables added together. Legs are now summed by what you deliver (owe at maturity) and what
 * you receive, per token, overall and per maturity month.
 */
import { legCurrencies, monthLabel } from "./schedule";

/** Locks still open: pending (not yet on-chain) or active. */
export const OPEN_STATUSES: ReadonlySet<string> = new Set(["pending", "active"]);

export interface ExposureLock {
  side: "sell_base" | "buy_base";
  status: string;
  /** ISO timestamp. */
  maturity: string;
  deliverAmount: string;
  receiveAmount: string;
  deposit: string;
}

export interface TokenAmounts {
  USDC: bigint;
  EURC: bigint;
}

export interface Flows {
  /** What you deliver at maturity: owed. */
  deliver: TokenAmounts;
  /** What you receive at maturity: guaranteed. */
  receive: TokenAmounts;
}

export interface ExposureMonth<T extends ExposureLock> extends Flows {
  /** "2027-0" (UTC year and zero-based month): stable React key. */
  key: string;
  /** "Jan 2027" (UTC). */
  label: string;
  /** Every lock maturing in the month, open or not, by maturity. */
  locks: T[];
}

export interface Exposure<T extends ExposureLock> extends Flows {
  /** Deposits held for open locks, USDC. */
  deposits: bigint;
  /** The first open lock maturing after `nowMs`. */
  next: T | null;
  /** Months in maturity order. Sums count open locks only. */
  months: ExposureMonth<T>[];
}

const zero = (): TokenAmounts => ({ USDC: 0n, EURC: 0n });

function add(f: Flows, l: ExposureLock): void {
  const c = legCurrencies(l.side);
  f.deliver[c.deliver] += BigInt(l.deliverAmount);
  f.receive[c.receive] += BigInt(l.receiveAmount);
}

export function exposure<T extends ExposureLock>(locks: readonly T[], nowMs: number): Exposure<T> {
  const sorted = [...locks].sort((a, b) => Date.parse(a.maturity) - Date.parse(b.maturity));
  const out: Exposure<T> = {
    deliver: zero(),
    receive: zero(),
    deposits: 0n,
    next: null,
    months: [],
  };
  const byKey = new Map<string, ExposureMonth<T>>();
  for (const l of sorted) {
    const d = new Date(l.maturity);
    const key = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    let m = byKey.get(key);
    if (!m) {
      m = {
        key,
        label: monthLabel(d.getUTCFullYear(), d.getUTCMonth() + 1),
        locks: [],
        deliver: zero(),
        receive: zero(),
      };
      byKey.set(key, m);
      out.months.push(m);
    }
    m.locks.push(l);
    if (!OPEN_STATUSES.has(l.status)) continue;
    add(m, l);
    add(out, l);
    out.deposits += BigInt(l.deposit);
    if (!out.next && Date.parse(l.maturity) > nowMs) out.next = l;
  }
  return out;
}

/** The tokens with a non-zero amount, USDC first; a lone zero USDC when both are zero. */
export function nonZero(t: TokenAmounts): Array<{ token: "USDC" | "EURC"; minor: bigint }> {
  const out = (["USDC", "EURC"] as const)
    .filter((token) => t[token] !== 0n)
    .map((token) => ({ token, minor: t[token] }));
  return out.length > 0 ? out : [{ token: "USDC", minor: 0n }];
}

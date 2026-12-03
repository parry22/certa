import { fromMinorString, type AssetCode, type Money } from "@certa/money";

const DATE_TIME = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

/** "3 Dec 2026, 14:05 UTC", or the raw value when it is not a date. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${DATE_TIME.format(d)} UTC`;
}

const INTEGER = /^-?\d+$/;

/** A minor-unit integer string as Money, or null when it is not one. */
export function minorMoney(value: string, currency: AssetCode): Money | null {
  return INTEGER.test(value) ? fromMinorString(value, currency) : null;
}

/** b − a for two minor-unit integer strings, or null when either is not one. */
export function minorDifference(a: string, b: string): bigint | null {
  return INTEGER.test(a) && INTEGER.test(b) ? BigInt(b) - BigInt(a) : null;
}

/** A plain count with thousands separators. */
export function formatCount(n: number): string {
  return n.toLocaleString("en-GB");
}

/** Basis points as a percentage: 6000 → "60%". */
export function bpsPercent(bps: number): string {
  return `${bps / 100}%`;
}

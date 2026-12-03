/**
 * Display helpers shared by server pages and client forms. Amounts stay bigint minor units
 * until <Money> formats them.
 */
import { fromMinorString, formatRate, parseRate, type Money } from "@certa/money";
import type { Side } from "./types";

export const usdc = (minor: string | bigint): Money =>
  fromMinorString(typeof minor === "bigint" ? minor.toString() : minor, "USDC");
export const eurc = (minor: string | bigint): Money =>
  fromMinorString(typeof minor === "bigint" ? minor.toString() : minor, "EURC");

/** The token of each leg: sell_base delivers USDC and receives EURC; buy_base the reverse. */
export function legs(side: Side) {
  return side === "sell_base"
    ? ({ deliver: "USDC", receive: "EURC" } as const)
    : ({ deliver: "EURC", receive: "USDC" } as const);
}

export const deliverMoney = (side: Side, minor: string): Money =>
  fromMinorString(minor, legs(side).deliver);
export const receiveMoney = (side: Side, minor: string): Money =>
  fromMinorString(minor, legs(side).receive);

/** "0.918034 EURC per USDC". */
export function rateText(rate: string): string {
  return `${formatRate(parseRate(rate, "USDC", "EURC"), 6)} EURC per USDC`;
}

export const sideText = (side: Side) =>
  side === "sell_base" ? "Deliver USDC, receive EURC" : "Deliver EURC, receive USDC";

/** Upfront USDC of a quote or lock: deposit, fee and any partner markup. */
export const upfrontMinor = (q: { deposit: string; fee: string; partnerMarkup: string }) =>
  BigInt(q.deposit) + BigInt(q.fee) + BigInt(q.partnerMarkup);

export const shortHash = (h: string) => (h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h);

/** Fixed-zone date and time, identical on server and client. */
export function utcDateTime(iso: string): string {
  const d = new Date(iso);
  return (
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d) + " UTC"
  );
}

/** Parsing the demo's API request bodies. Returns plain errors the page can show. */
import { getAddress, isAddress, type Address } from "viem";
import { stockBySymbol, type Stock } from "./stocks";
import type { Side } from "./pricing";

export interface QuoteRequest {
  account: Address;
  stock: Stock;
  side: Side;
  usdcNotional: bigint;
  days: number;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseQuoteRequest(body: unknown): Parsed<QuoteRequest> {
  if (typeof body !== "object" || body === null) return { ok: false, error: "Send a JSON body." };
  const b = body as Record<string, unknown>;
  if (b.notUsPerson !== true) {
    return {
      ok: false,
      error: "Confirm you are not a US person: Stock Locks is not offered in the United States.",
    };
  }
  if (typeof b.account !== "string" || !isAddress(b.account)) {
    return { ok: false, error: "Connect a wallet first." };
  }
  const stock = typeof b.symbol === "string" ? stockBySymbol(b.symbol) : undefined;
  if (!stock) return { ok: false, error: "Pick AAPL, TSLA or NVDA." };
  if (b.side !== "buy" && b.side !== "sell") return { ok: false, error: "Pick buy or sell." };
  if (typeof b.usdcNotional !== "string" || !/^\d{1,15}$/.test(b.usdcNotional)) {
    return { ok: false, error: "Enter an amount in USDC." };
  }
  if (typeof b.days !== "number" || !Number.isInteger(b.days)) {
    return { ok: false, error: "Pick a date." };
  }
  return {
    ok: true,
    value: {
      account: getAddress(b.account),
      stock,
      side: b.side,
      usdcNotional: BigInt(b.usdcNotional),
      days: b.days,
    },
  };
}

export function parseLockId(body: unknown): Parsed<bigint> {
  const id =
    typeof body === "object" && body !== null ? (body as { lockId?: unknown }).lockId : null;
  if (typeof id !== "string" || !/^\d{1,20}$/.test(id) || id === "0") {
    return { ok: false, error: "Which lock?" };
  }
  return { ok: true, value: BigInt(id) };
}

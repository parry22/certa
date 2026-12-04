/** Parsing the demo's API request bodies. Returns plain errors the page (or an agent) can show. */
import {
  QuoteError,
  earningsSchedule,
  maturityOn,
  parseShares,
  stockBySymbol,
  type Direction,
  type Product,
  type ReleaseTiming,
  type Stock,
} from "@certa/stock-locks";
import { getAddress, isAddress, type Address } from "viem";

export interface QuoteRequest {
  account: Address;
  stock: Stock;
  product: Product;
  direction: Direction;
  /** 8-decimal share units. */
  shares: bigint;
  maturity: number;
  eventTime?: number;
  protection?: number;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const PRODUCTS: readonly Product[] = ["forward", "earnings", "collar"];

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
  if (!stock) return { ok: false, error: "Pick one of AAPL, TSLA, NVDA, GOOGL, META, AMZN, MSFT." };
  const product = (b.product ?? "forward") as Product;
  if (!PRODUCTS.includes(product)) {
    return { ok: false, error: "Pick a forward, an earnings lock or a zero-cost collar." };
  }
  if (b.direction !== "long" && b.direction !== "short") {
    return { ok: false, error: "Lock a buying price (long) or a selling price (short)." };
  }
  const shares = typeof b.shares === "string" ? parseShares(b.shares) : null;
  if (shares === null) return { ok: false, error: "Enter a number of shares, like 10 or 2.5." };

  let protection: number | undefined;
  if (b.protection !== undefined) {
    if (typeof b.protection !== "number" || !Number.isFinite(b.protection)) {
      return { ok: false, error: "Collar width is a fraction, like 0.1 for 10%." };
    }
    protection = b.protection;
  }
  if (product === "collar" && protection === undefined) protection = 0.1;

  try {
    if (product === "earnings") {
      const timing = (b.timing ?? "after-close") as ReleaseTiming;
      if (timing !== "after-close" && timing !== "before-open") {
        return { ok: false, error: "The release is before the open or after the close." };
      }
      if (typeof b.date !== "string") return { ok: false, error: "Pick the earnings date." };
      const { eventTime, maturity } = earningsSchedule(b.date, timing);
      return {
        ok: true,
        value: {
          account: getAddress(b.account),
          stock,
          product,
          direction: b.direction,
          shares,
          maturity,
          eventTime,
          protection,
        },
      };
    }
    if (typeof b.date !== "string") return { ok: false, error: "Pick a maturity date." };
    return {
      ok: true,
      value: {
        account: getAddress(b.account),
        stock,
        product,
        direction: b.direction,
        shares,
        maturity: maturityOn(b.date),
        protection: product === "collar" ? protection : undefined,
      },
    };
  } catch (err) {
    if (err instanceof QuoteError) return { ok: false, error: err.message };
    throw err;
  }
}

export function parseLockId(body: unknown): Parsed<bigint> {
  const id =
    typeof body === "object" && body !== null ? (body as { lockId?: unknown }).lockId : null;
  if (typeof id !== "string" || !/^\d{1,20}$/.test(id) || id === "0") {
    return { ok: false, error: "Which lock?" };
  }
  return { ok: true, value: BigInt(id) };
}

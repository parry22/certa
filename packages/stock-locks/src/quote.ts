/**
 * The signed quote StockLockManager accepts (EIP-712 "StockQuote"), and its JSON form for
 * HTTP and MCP (bigints as decimal strings).
 */
import type { Address, Hex } from "viem";

export interface StockQuote {
  customer: Address;
  stockId: Hex;
  product: number;
  direction: number;
  quantity: bigint;
  lowerStrike: bigint;
  upperStrike: bigint;
  deposit: bigint;
  fee: bigint;
  partnerMarkup: bigint;
  partnerId: Hex;
  eventTime: bigint;
  maturity: bigint;
  expiry: bigint;
  nonce: bigint;
}

export const STOCK_QUOTE_TYPES = {
  StockQuote: [
    { name: "customer", type: "address" },
    { name: "stockId", type: "bytes32" },
    { name: "product", type: "uint8" },
    { name: "direction", type: "uint8" },
    { name: "quantity", type: "uint256" },
    { name: "lowerStrike", type: "uint256" },
    { name: "upperStrike", type: "uint256" },
    { name: "deposit", type: "uint256" },
    { name: "fee", type: "uint256" },
    { name: "partnerMarkup", type: "uint256" },
    { name: "partnerId", type: "bytes32" },
    { name: "eventTime", type: "uint64" },
    { name: "maturity", type: "uint64" },
    { name: "expiry", type: "uint64" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

export function stockQuoteDomain(chainId: number, verifyingContract: Address) {
  return { name: "Certa StockLockManager", version: "1", chainId, verifyingContract } as const;
}

const BIG_FIELDS = [
  "quantity",
  "lowerStrike",
  "upperStrike",
  "deposit",
  "fee",
  "partnerMarkup",
  "eventTime",
  "maturity",
  "expiry",
  "nonce",
] as const;

export type StockQuoteJson = Omit<StockQuote, (typeof BIG_FIELDS)[number]> &
  Record<(typeof BIG_FIELDS)[number], string>;

export function quoteToJson(q: StockQuote): StockQuoteJson {
  const out: Record<string, unknown> = { ...q };
  for (const k of BIG_FIELDS) out[k] = q[k].toString();
  return out as StockQuoteJson;
}

export function quoteFromJson(j: StockQuoteJson): StockQuote {
  const out: Record<string, unknown> = { ...j };
  for (const k of BIG_FIELDS) out[k] = BigInt(j[k]);
  return out as unknown as StockQuote;
}

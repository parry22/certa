/**
 * Shared domain types for Certa, as Zod schemas.
 *
 * Wire format (API, DB JSON, queues): amounts are integer strings in minor units,
 * rates are decimal strings, timestamps are ISO 8601 UTC. Parsing turns them into
 * exact @certa/money values; nothing becomes a JS number.
 */
import { z } from "zod";
import { ASSETS, fromMinorString, parseRate, type AssetCode } from "@certa/money";

export const assetCode = z.enum(Object.keys(ASSETS) as [AssetCode, ...AssetCode[]]);
export const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
export const txHash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
export const id = z.string().min(1);
export const timestamp = z.iso.datetime({ offset: false });

/** { amount: "10000000000", currency: "USDC" } → Money */
export const moneySchema = z
  .object({ amount: z.string().regex(/^-?\d+$/), currency: assetCode })
  .transform((m) => fromMinorString(m.amount, m.currency));

export const PAIRS = ["USDC/EURC"] as const;
export const pair = z.enum(PAIRS);
export type Pair = z.infer<typeof pair>;

/** "sell_base": customer delivers USDC, receives EURC. "buy_base": the reverse. */
export const side = z.enum(["sell_base", "buy_base"]);

/** "0.918" quoted as 1 base = 0.918 quote. */
export const rateSchema = z
  .object({ value: z.string(), base: assetCode, quote: assetCode })
  .transform((r) => parseRate(r.value, r.base, r.quote));

export const TENORS_DAYS_V1 = [7, 30, 60] as const;
export const tenorDays = z.number().int().positive();

export const partnerStatus = z.enum(["pending", "sandbox", "live", "suspended"]);
export const partnerSchema = z.object({
  id,
  name: z.string().min(1),
  status: partnerStatus,
  revenueShareBps: z.number().int().min(0).max(10_000),
  feeMarkupBps: z.number().int().min(0),
  payoutAddress: address.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Partner = z.infer<typeof partnerSchema>;

export const kybStatus = z.enum(["new", "kyb_pending", "approved", "rejected", "blocked"]);
export const customerSchema = z.object({
  id,
  partnerId: id.nullable(),
  company: z.string().min(1),
  country: z.string().length(2),
  walletAddresses: z.array(address),
  kybStatus,
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Customer = z.infer<typeof customerSchema>;

export const quoteStatus = z.enum(["issued", "accepted", "expired"]);
export const quoteSchema = z.object({
  id,
  customerId: id,
  partnerId: id.nullable(),
  pair,
  side,
  notional: moneySchema,
  counterAmount: moneySchema,
  rate: rateSchema,
  fee: moneySchema,
  feeBps: z.number().int().min(0),
  depositRequired: moneySchema,
  tenorDays,
  maturityDate: z.iso.date(),
  expiresAt: timestamp,
  nonce: z.string().regex(/^\d+$/),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
  status: quoteStatus,
  createdAt: timestamp,
});
export type Quote = z.infer<typeof quoteSchema>;

export const lockStatus = z.enum(["active", "settled", "cancelled", "defaulted"]);
export const lockSchema = z.object({
  id,
  chainId: z.number().int().positive(),
  onchainId: z.string().regex(/^\d+$/),
  quoteId: id,
  customerId: id,
  partnerId: id.nullable(),
  pair,
  side,
  notional: moneySchema,
  counterAmount: moneySchema,
  rate: rateSchema,
  deposit: moneySchema,
  maturityDate: z.iso.date(),
  status: lockStatus,
  createTxHash: txHash,
  settleTxHash: txHash.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Lock = z.infer<typeof lockSchema>;

export const depositStatus = z.enum(["held", "released", "seized"]);
export const depositSchema = z.object({
  id,
  lockId: id,
  amount: moneySchema,
  status: depositStatus,
  txHash,
  createdAt: timestamp,
});
export type Deposit = z.infer<typeof depositSchema>;

export const hedgeOrderStatus = z.enum(["placed", "filled", "cancelled", "failed"]);
export const hedgeOrderSchema = z.object({
  id,
  venue: z.string().min(1),
  pair,
  side: z.enum(["buy", "sell"]),
  size: moneySchema,
  price: rateSchema.nullable(),
  fees: moneySchema,
  status: hedgeOrderStatus,
  lockIds: z.array(id),
  createdAt: timestamp,
});
export type HedgeOrder = z.infer<typeof hedgeOrderSchema>;

/** A venue position snapshot (taken every minute by the hedger). */
export const hedgeSchema = z.object({
  venue: z.string().min(1),
  pair,
  size: moneySchema,
  entryRate: rateSchema.nullable(),
  margin: moneySchema,
  fundingPaid: moneySchema,
  at: timestamp,
});
export type Hedge = z.infer<typeof hedgeSchema>;

export const poolPositionStatus = z.enum(["active", "withdrawing", "closed"]);
export const poolPositionSchema = z.object({
  investorId: id,
  shares: z.string().regex(/^\d+$/),
  deposited: moneySchema,
  withdrawn: moneySchema,
  pendingWithdrawal: moneySchema,
  status: poolPositionStatus,
  updatedAt: timestamp,
});
export type PoolPosition = z.infer<typeof poolPositionSchema>;

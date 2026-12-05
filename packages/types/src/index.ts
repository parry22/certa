/**
 * Shared domain types for WeaveOS, as Zod schemas.
 *
 * Wire format (API, DB JSON, queues): amounts are integer strings in minor units,
 * rates are decimal strings, record timestamps are ISO 8601 UTC. Values that mirror the
 * on-chain structs in contracts/src/libraries/Types.sol (maturity, expiry, on-chain
 * creation time) are unix seconds, as the contracts store them (uint64). Parsing turns
 * amounts and rates into exact @certa/money values; nothing becomes a JS number.
 */
import { z } from "zod";
import { ASSETS, MoneyError, fromMinorString, parseRate, type AssetCode } from "@certa/money";

export const assetCode = z.enum(Object.keys(ASSETS) as [AssetCode, ...AssetCode[]]);
export const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
export const txHash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
export const id = z.string().min(1);
export const timestamp = z.iso.datetime({ offset: false });
/** Unix time in whole seconds, as the contracts store it (uint64). */
export const unixSeconds = z.int().nonnegative();
/** An unsigned on-chain integer (uint256), e.g. an id or a nonce, as a decimal string. */
export const uintString = z.string().regex(/^\d+$/);

/** { amount: "10000000000", currency: "USDC" } → Money. Signed (e.g. P&L, positions). */
export const moneySchema = z
  .object({ amount: z.string().regex(/^-?\d+$/), currency: assetCode })
  .transform((m) => fromMinorString(m.amount, m.currency));

/** Money that can never be negative: notionals, fees, deposits, balances. */
export const nonNegativeMoneySchema = z
  .object({
    amount: z.string().regex(/^\d+$/, "Expected a non-negative integer amount"),
    currency: assetCode,
  })
  .transform((m) => fromMinorString(m.amount, m.currency));

/** Non-negative USDC: fees, deposits, reserves and USDC notionals are always USDC. */
export const usdcMoneySchema = z
  .object({
    amount: z.string().regex(/^\d+$/, "Expected a non-negative integer amount"),
    currency: z.literal("USDC"),
  })
  .transform((m) => fromMinorString(m.amount, m.currency));

export const PAIRS = ["USDC/EURC"] as const;
export const pair = z.enum(PAIRS);
export type Pair = z.infer<typeof pair>;

/** "sell_base": customer delivers USDC, receives EURC. "buy_base": the reverse. */
export const side = z.enum(["sell_base", "buy_base"]);

/**
 * "0.918" quoted as 1 base = 0.918 quote. Plain positive decimal (no sign, exponent or
 * separators), at most 18 decimals, base and quote different. Invalid input is reported
 * as a Zod issue: safeParse never throws.
 */
export const rateSchema = z
  .object({
    value: z.string().regex(/^\d+(?:\.\d+)?$/, 'Expected a plain decimal rate, e.g. "0.918"'),
    base: assetCode,
    quote: assetCode,
  })
  .refine((r) => r.base !== r.quote, {
    message: "A rate needs two different assets",
    path: ["quote"],
  })
  .transform((r, ctx) => {
    try {
      return parseRate(r.value, r.base, r.quote);
    } catch (err) {
      if (!(err instanceof MoneyError)) throw err;
      ctx.issues.push({ code: "custom", message: err.message, input: r.value, path: ["value"] });
      return z.NEVER;
    }
  });

/** Tenors the UI suggests; any tenor from 1 hour to 365 days can be quoted. */
export const TENORS_DAYS_V1 = [7, 30, 60] as const;
export const tenorDays = z.number().int().positive();
/** Lock length in seconds (1-hour and weekend locks need finer than days). */
export const tenorSeconds = z.number().int().positive();
/** Types.sol `bytes32`, e.g. Quote.partnerId on-chain. */
export const bytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);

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

/** What the customer delivers and receives at maturity, as in Types.sol. */
const legs = {
  pair,
  side,
  /** Customer wallet that signs and funds the lock (Quote.customer / Lock.customer). */
  customer: address,
  /** Wallet that receives the customer's leg at settlement (Quote.receiver / Lock.receiver). */
  receiver: address,
  /** deliverAmount; its currency is the delivered token. */
  deliverAmount: nonNegativeMoneySchema,
  /** receiveAmount; its currency is the received token. */
  receiveAmount: nonNegativeMoneySchema,
  rate: rateSchema,
  deposit: usdcMoneySchema,
  /** Settlement time, unix seconds (uint64 maturity). */
  maturity: unixSeconds,
};

type Legs = {
  pair: Pair;
  side: z.infer<typeof side>;
  deliverAmount: { currency: AssetCode };
  receiveAmount: { currency: AssetCode };
  rate: { base: AssetCode; quote: AssetCode };
};

/**
 * Cross-field rules shared by quotes and locks: SELL_BASE delivers the pair's base
 * (USDC) and receives its quote (EURC); BUY_BASE is the reverse. The rate is quoted
 * for the pair.
 */
function checkLegs(v: Legs, ctx: z.RefinementCtx): void {
  const [base, quote] = v.pair.split("/") as [AssetCode, AssetCode];
  const [deliver, receive] = v.side === "sell_base" ? [base, quote] : [quote, base];
  if (v.deliverAmount.currency !== deliver) {
    ctx.addIssue({
      code: "custom",
      path: ["deliverAmount", "currency"],
      message: `${v.side} on ${v.pair} delivers ${deliver}`,
    });
  }
  if (v.receiveAmount.currency !== receive) {
    ctx.addIssue({
      code: "custom",
      path: ["receiveAmount", "currency"],
      message: `${v.side} on ${v.pair} receives ${receive}`,
    });
  }
  if (v.rate.base !== base || v.rate.quote !== quote) {
    ctx.addIssue({ code: "custom", path: ["rate"], message: `Rate must be quoted as ${v.pair}` });
  }
}

export const quoteStatus = z.enum(["issued", "accepted", "expired"]);
/** A signed quote: the off-chain record plus every field of Types.sol `Quote`. */
export const quoteSchema = z
  .object({
    id,
    customerId: id,
    /** The partner's database id; `onchainPartnerId` is the bytes32 the quote signs. */
    partnerId: id.nullable(),
    onchainPartnerId: bytes32,
    ...legs,
    /** The USDC leg; every risk limit is measured in it. */
    usdcNotional: usdcMoneySchema,
    fee: usdcMoneySchema,
    feeBps: z.number().int().min(0),
    /** Paid to the partner at lock creation (Quote.partnerMarkup); zero without a partner. */
    partnerMarkup: usdcMoneySchema,
    tenorSeconds,
    /** Last moment the quote can be accepted, unix seconds (uint64 expiry). */
    expiry: unixSeconds,
    nonce: uintString,
    signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
    status: quoteStatus,
    createdAt: timestamp,
  })
  .superRefine(checkLegs);
export type Quote = z.infer<typeof quoteSchema>;

/** A signed price for cancelling an active lock early (Types.sol `CancelQuote`). */
export const cancelQuoteSchema = z.object({
  /** On-chain lock id (uint256). */
  lockId: uintString,
  /** Paid in USDC: first from the deposit, any excess from the customer. */
  cost: usdcMoneySchema,
  expiry: unixSeconds,
  nonce: uintString,
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
});
export type CancelQuote = z.infer<typeof cancelQuoteSchema>;

export const lockStatus = z.enum(["active", "settled", "cancelled", "defaulted"]);
/** A lock: the off-chain record plus every field of Types.sol `Lock`. */
export const lockSchema = z
  .object({
    id,
    chainId: z.number().int().positive(),
    onchainId: uintString,
    quoteId: id,
    customerId: id,
    partnerId: id.nullable(),
    ...legs,
    /** Token addresses of the two legs (Lock.deliverToken / Lock.receiveToken). */
    deliverToken: address,
    receiveToken: address,
    usdcNotional: usdcMoneySchema,
    /** Pool capital held for this lock until it closes. */
    reserve: usdcMoneySchema,
    status: lockStatus,
    /** Block time the lock was created, unix seconds (Lock.createdAt). */
    onchainCreatedAt: unixSeconds,
    createTxHash: txHash,
    settleTxHash: txHash.nullable(),
    /** Record timestamps (database row). */
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .superRefine(checkLegs);
export type Lock = z.infer<typeof lockSchema>;

export const depositStatus = z.enum(["held", "released", "seized"]);
export const depositSchema = z.object({
  id,
  lockId: id,
  amount: usdcMoneySchema,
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
  size: nonNegativeMoneySchema,
  price: rateSchema.nullable(),
  fees: nonNegativeMoneySchema,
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
  deposited: usdcMoneySchema,
  withdrawn: usdcMoneySchema,
  pendingWithdrawal: usdcMoneySchema,
  status: poolPositionStatus,
  updatedAt: timestamp,
});
export type PoolPosition = z.infer<typeof poolPositionSchema>;

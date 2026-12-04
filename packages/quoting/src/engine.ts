import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { getAddress, type Address, type Hex } from "viem";
import type { CertaConfig } from "@certa/config";
import type { Clock, FxVenue, PriceFeed } from "@certa/adapters";
import {
  PricingError,
  WAD,
  bps,
  div,
  formatWad,
  parseWad,
  priceLock,
  signedBps,
  type PricingParams,
} from "@certa/pricing-model";
import { PAIRS } from "@certa/types";
import type { RateLimiter } from "./limits.js";
import type { RiskReader } from "./risk.js";
import type { QuoteSigner } from "./signer.js";
import type { ModelParams, ParamsStore, QuoteStore, StoredQuote } from "./stores.js";
import { pairIdOf, type QuoteMessage, type WindowQuoteMessage } from "./typed-data.js";

const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "a 32-byte hex string");
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "an address");

export const quoteRequest = z
  .object({
    pair: z.enum(PAIRS),
    side: z.enum(["sell_base", "buy_base"]),
    /** USDC leg, integer minor units as a string. */
    usdcNotional: z.string().regex(/^[1-9]\d{0,17}$/, "a positive integer string in minor units"),
    tenorSeconds: z.number().int().positive().optional(),
    /** Unix seconds; alternative to tenorSeconds for an exact maturity date. */
    maturity: z.number().int().positive().optional(),
    /**
     * Window locks (2026-12-04): unix seconds from which the customer may draw down, before
     * maturity. A time already past opens the window as soon as the lock exists.
     */
    windowStart: z.number().int().nonnegative().optional(),
    customer: address,
    receiver: address.optional(),
    tier: z.string().optional(),
    partnerId: hex32.optional(),
    /** Partner markup, percent of notional: "0.5" means 0.5%. 0 to 5, up to 8 decimals. */
    spreadPercent: z
      .string()
      .regex(/^\d{1,2}(\.\d{1,8})?$/, "a decimal string such as 0.5")
      .optional(),
  })
  .refine((r) => (r.tenorSeconds === undefined) !== (r.maturity === undefined), {
    message: "send exactly one of tenorSeconds or maturity",
  });
export type QuoteRequest = z.infer<typeof quoteRequest>;

export type RefusalCode =
  | "INVALID_REQUEST"
  | "RATE_LIMITED"
  | "TENOR_OUT_OF_RANGE"
  | "STALE_PRICE"
  | "FEEDS_DISAGREE"
  | "LIMIT_EXCEEDED"
  | "INSUFFICIENT_LIQUIDITY"
  /** The lock cannot be cancelled in its current state (not active, or at/after maturity). */
  | "WRONG_STATE"
  /** A dependency is not configured here (window locks without a WindowLockManager). */
  | "UNAVAILABLE";

/** A quote we will not give, with the reason in plain words. */
export class Refusal extends Error {
  constructor(
    readonly code: RefusalCode,
    message: string,
    readonly status: number,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface EngineDeps {
  config: CertaConfig;
  clock: Clock;
  priceFeeds: PriceFeed[];
  venue: FxVenue;
  risk: RiskReader;
  signer: QuoteSigner;
  limiter: RateLimiter;
  params: ParamsStore;
  quotes: QuoteStore;
}

export function toModelParams(p: ModelParams, feeBps: number): PricingParams {
  const m = p.model;
  return {
    rateBase: parseWad(m.rateBase),
    rateQuote: parseWad(m.rateQuote),
    venueFee: bps(m.venueFeeBps),
    slippageAtDepth: bps(m.slippageAtDepthBps),
    fundingPerYear: bps(m.fundingBpsPerYear),
    bufferK: parseWad(m.bufferK),
    feeBps: BigInt(feeBps),
    depositBps: BigInt(m.depositBps),
  };
}

/** Both sources fresh and in agreement, or no quote. Returns the mid of the two. */
async function readSpot(
  d: Pick<EngineDeps, "config" | "clock" | "priceFeeds">,
  pair: (typeof PAIRS)[number],
) {
  const { maxFeedStalenessSeconds, maxFeedDeviationBps } = d.config.pricing;
  if (d.priceFeeds.length < 2) {
    // The brief's rule needs two independent sources; one source cannot be cross-checked.
    throw new Refusal(
      "STALE_PRICE",
      "Two price sources are needed to quote and fewer are configured, so no quote can be given.",
      503,
    );
  }
  const now = d.clock.now().getTime();
  const quotes = await Promise.all(d.priceFeeds.map((f) => f.getPrice(pair)));
  for (const q of quotes) {
    const age = (now - q.updatedAt.getTime()) / 1000;
    // A price from the future (beyond a few seconds of clock skew) is as unusable as a stale one.
    if (age > maxFeedStalenessSeconds || age < -MAX_CLOCK_SKEW_SECONDS || q.rate.scaled <= 0n) {
      throw new Refusal(
        "STALE_PRICE",
        q.rate.scaled <= 0n || age < 0
          ? `The ${q.source} price is not usable right now, so no quote can be given.`
          : `The ${q.source} price is ${Math.round(age)} seconds old, more than the ${maxFeedStalenessSeconds}-second limit, so no quote can be given right now.`,
        503,
        { source: q.source, ageSeconds: Math.round(age) },
      );
    }
  }
  const rates = quotes.map((q) => q.rate.scaled);
  const lo = rates.reduce((a, b) => (b < a ? b : a));
  const hi = rates.reduce((a, b) => (b > a ? b : a));
  if ((hi - lo) * 10_000n > lo * BigInt(maxFeedDeviationBps)) {
    throw new Refusal(
      "FEEDS_DISAGREE",
      `The price sources differ by more than ${maxFeedDeviationBps / 100}%, so no quote can be given right now.`,
      503,
      { sources: quotes.map((q) => ({ source: q.source, rate: formatWad(q.rate.scaled, 8) })) },
    );
  }
  const spot = div(
    rates.reduce((a, b) => a + b, 0n),
    BigInt(rates.length),
    "halfEven",
  );
  return { spot, sources: quotes };
}

/** Shared with the early-cancellation price (cancel.ts): same feeds, same checks. */
export { readSpot };

/** Tolerance for a price source whose timestamp is slightly ahead of our clock. */
const MAX_CLOCK_SKEW_SECONDS = 5;

export function hashKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

/**
 * Who a /v1 quote is for (Phase 4). The per-minute quote cap then counts per customer of the
 * organisation, so one partner key can serve many customers; the pricing service's own routes
 * (no owner) keep counting per API key.
 */
export interface QuoteOwner {
  organisationId: string;
  customerId: string;
  mode: "test" | "live";
  /** The caller, as `api_key:<id>` or `user:<id>`; stored hashed in apiKeyHash. */
  caller: string;
}

export async function createQuote(
  d: EngineDeps,
  apiKey: string,
  body: unknown,
  owner?: QuoteOwner,
) {
  const parsed = quoteRequest.safeParse(body);
  if (!parsed.success) {
    throw new Refusal("INVALID_REQUEST", "The request is not valid.", 400, {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  const req = parsed.data;
  const nowMs = d.clock.now().getTime();
  const keyHash = hashKey(owner ? owner.caller : apiKey);
  const limitKey = owner ? `customer:${owner.organisationId}:${owner.customerId}` : keyHash;
  if (!(await d.limiter.take(limitKey, nowMs))) {
    throw new Refusal(
      "RATE_LIMITED",
      `Too many quote requests. The limit is ${d.config.pricing.quotesPerMinutePerKey} a minute per ${owner ? "customer" : "API key"}.`,
      429,
    );
  }

  // LockManager measures the tenor from the block that creates the lock, which can be as
  // late as the quote's expiry. So the shortest tenor is checked from the expiry and the
  // longest from now: a quote for tenorSeconds matures tenorSeconds after its expiry
  // (capped at the longest tenor), and the price covers the whole time to maturity.
  const nowS = Math.floor(nowMs / 1000);
  const { minTenorSeconds, maxTenorSeconds, quoteTtlSeconds } = d.config.pricing;
  const expiryS = nowS + quoteTtlSeconds;
  const maturityS =
    req.tenorSeconds !== undefined
      ? Math.min(expiryS + req.tenorSeconds, nowS + maxTenorSeconds)
      : (req.maturity ?? 0);
  const requested = req.tenorSeconds ?? maturityS - nowS;
  if (
    requested < minTenorSeconds ||
    requested > maxTenorSeconds ||
    maturityS - expiryS < minTenorSeconds ||
    maturityS - nowS > maxTenorSeconds
  ) {
    throw new Refusal(
      "TENOR_OUT_OF_RANGE",
      `Locks run from ${minTenorSeconds / 3600} hour to ${maxTenorSeconds / 86400} days ahead, counted from when the quote expires.`,
      400,
    );
  }
  const tenor = maturityS - nowS;
  // A window lock: drawdowns from windowStart until maturity, priced at the worst forward.
  const windowStartS = req.windowStart;
  if (windowStartS !== undefined) {
    if (windowStartS >= maturityS) {
      throw new Refusal("INVALID_REQUEST", "The window must open before the lock matures.", 400, {
        issues: [{ path: "windowStart", message: "must be before maturity" }],
      });
    }
    if (!d.signer.signWindow) {
      throw new Refusal(
        "UNAVAILABLE",
        "Window locks are not available in this environment yet: no WindowLockManager is configured.",
        503,
      );
    }
  }
  const spreadPercent = req.spreadPercent ? parseWad(req.spreadPercent) : 0n;
  if (spreadPercent > 5n * WAD) {
    throw new Refusal(
      "INVALID_REQUEST",
      "A partner markup can be at most 5% of the notional.",
      400,
    );
  }
  if (spreadPercent > 0n && !req.partnerId) {
    throw new Refusal("INVALID_REQUEST", "A partner markup needs a partnerId.", 400);
  }

  const { version, params } = await d.params.current();
  const tier = req.tier ?? "standard";
  const feeBps = params.feeTiers[tier];
  if (feeBps === undefined) {
    throw new Refusal("INVALID_REQUEST", `Unknown pricing tier "${tier}".`, 400);
  }

  const pairId = pairIdOf(req.pair);
  const notional = BigInt(req.usdcNotional);
  const side = req.side === "sell_base" ? 0 : 1;
  const customer = getAddress(req.customer) as Address;

  const reserve = div(notional * BigInt(d.config.risk.poolReserveBps), 10_000n, "floor");
  if (reserve === 0n) {
    // LockManager reverts ReserveTooSmall: the pool must reserve at least one minor unit.
    throw new Refusal("INVALID_REQUEST", "This amount is too small to lock.", 400);
  }

  // The price feeds, the chain's risk check and the venue are independent reads, each a
  // network round trip: make them together. Refusals keep their order: a stale price first,
  // then a breached limit, then the venue and exposure reads.
  const [spotRead, limitRead, marketRead] = await Promise.allSettled([
    readSpot(d, req.pair),
    d.risk.check({ customer, pairId, side, usdcNotional: notional, reserve }),
    Promise.all([
      d.venue.getDepth(req.pair),
      d.risk.netExposure(pairId),
      d.venue.getFundingRate(req.pair),
    ]),
  ]);
  if (spotRead.status === "rejected") throw spotRead.reason;
  const { spot, sources } = spotRead.value;
  if (limitRead.status === "rejected") throw limitRead.reason;
  const limit = limitRead.value;
  if (limit) throw new Refusal("LIMIT_EXCEEDED", limit.message, 422, { limit: limit.limit });
  if (marketRead.status === "rejected") throw marketRead.reason;
  const [depth, net, fundingRate] = marketRead.value;
  // Funding on the hedge (Phase 3: from the venue, replacing the configured figure). The hedge
  // of a sell_base lock is short USDC and receives funding when longs pay (rate > 0); a
  // buy_base hedge is long and pays it. Signed, and charged net of the forward points (decision
  // 2026-12-04): the rate is priced off what the perp hedge locks, so the carry is counted once.
  // Funding can turn over a lock's life; the risk buffer covers that.
  const fundingCostBps = req.side === "sell_base" ? -fundingRate : fundingRate;
  const modelParams = {
    ...toModelParams(params, feeBps),
    fundingPerYear: signedBps(fundingCostBps),
  };
  const depthMinor = depth.bid.minor < depth.ask.minor ? depth.bid.minor : depth.ask.minor;
  let out;
  try {
    out = priceLock(
      {
        side: req.side,
        notionalMinor: notional,
        tenorSeconds: BigInt(tenor),
        markupPercent: spreadPercent,
        ...(windowStartS !== undefined
          ? { windowStartSeconds: BigInt(windowStartS > nowS ? windowStartS - nowS : 0) }
          : {}),
      },
      { spot, volatility: parseWad(params.model.volatility), depthMinor, netExposureMinor: net },
      modelParams,
    );
  } catch (e) {
    if (e instanceof PricingError && e.code === "INSUFFICIENT_LIQUIDITY") {
      throw new Refusal(
        "INSUFFICIENT_LIQUIDITY",
        "The hedge venue cannot absorb this amount right now. Try a smaller amount.",
        503,
      );
    }
    if (e instanceof PricingError) throw new Refusal("INVALID_REQUEST", e.message, 400);
    throw e;
  }

  const message: QuoteMessage = {
    customer,
    receiver: getAddress(req.receiver ?? req.customer) as Address,
    pairId,
    side,
    deliverAmount: out.deliverMinor,
    receiveAmount: out.receiveMinor,
    rate: out.rate,
    fee: out.feeMinor,
    partnerMarkup: out.markupMinor,
    deposit: out.depositMinor,
    maturity: BigInt(maturityS),
    expiry: BigInt(expiryS),
    nonce: BigInt(`0x${randomBytes(32).toString("hex")}`),
    partnerId: (req.partnerId ?? `0x${"0".repeat(64)}`) as Hex,
  };
  const { digest, signature } =
    windowStartS !== undefined
      ? await d.signer.signWindow!({
          ...message,
          windowStart: BigInt(windowStartS),
        } satisfies WindowQuoteMessage)
      : await d.signer.sign(message);

  const components = {
    spot: formatWad(spot),
    sources: sources.map((s) => `${s.source}:${formatWad(s.rate.scaled, 8)}`).join(","),
    rateBase: params.model.rateBase,
    rateQuote: params.model.rateQuote,
    volatility: params.model.volatility,
    tYears: formatWad(out.t),
    forward: formatWad(out.forward),
    // What the perp hedge locks (spot carried at the venue's funding): the rate is priced off it.
    hedgeForward: formatWad(out.hedgeForward),
    venueFundingBpsPerYear: String(fundingRate),
    // Per fill; the hedge cost holds two (open and close).
    venueFeeBps: formatWad(out.venueFee * 10_000n, 6),
    slippageBps: formatWad(out.slippage * 10_000n, 6),
    fundingBps: formatWad(out.funding * 10_000n, 6),
    hedgeCostBps: formatWad(out.hedgeCost * 10_000n, 6),
    bufferBps: formatWad(out.buffer * 10_000n, 6),
    reducesExposure: out.reducesExposure,
    netExposureBefore: net.toString(),
    depth: depthMinor.toString(),
    feeBps,
    tier,
    spreadPercent: req.spreadPercent ?? "0",
    ...(out.window
      ? {
          windowStart: String(windowStartS),
          tWindowStartYears: formatWad(out.window.tStart),
          forwardAtWindowStart: formatWad(out.window.forwardAtStart),
          forwardAtMaturity: formatWad(out.window.forwardAtMaturity),
          // Which end of the window the rate is built on (the worse for the customer, by H).
          hedgeForwardAtWindowStart: formatWad(out.window.hedgeForwardAtStart),
          hedgeForwardAtMaturity: formatWad(out.window.hedgeForwardAtMaturity),
          windowWorstEnd: out.window.worstEnd,
        }
      : {}),
  };
  const stored: StoredQuote = {
    id: randomUUID(),
    apiKeyHash: keyHash,
    pair: req.pair,
    side: req.side,
    customer,
    receiver: message.receiver,
    usdcNotional: notional,
    deliverAmount: out.deliverMinor,
    receiveAmount: out.receiveMinor,
    rate: out.rate,
    fee: out.feeMinor,
    partnerMarkup: out.markupMinor,
    deposit: out.depositMinor,
    maturity: new Date(Number(message.maturity) * 1000),
    expiry: new Date(Number(message.expiry) * 1000),
    nonce: message.nonce,
    partnerId: message.partnerId,
    windowStart: windowStartS !== undefined ? new Date(windowStartS * 1000) : null,
    components,
    paramsVersion: version,
    digest,
    signature,
    createdAt: new Date(nowMs),
    ...(owner
      ? { organisationId: owner.organisationId, customerId: owner.customerId, mode: owner.mode }
      : {}),
  };
  await d.quotes.save(stored);
  return present(stored, d.signer.address);
}

/** The quote object of the brief, money as integer strings in minor units. */
export function present(q: StoredQuote, signer: Address) {
  return {
    quoteId: q.id,
    pair: q.pair,
    side: q.side,
    usdcNotional: q.usdcNotional.toString(),
    deliverAmount: q.deliverAmount.toString(),
    receiveAmount: q.receiveAmount.toString(),
    rate: formatWad(q.rate),
    rateScaled: q.rate.toString(),
    fee: { amount: q.fee.toString(), bps: q.components.feeBps },
    partnerMarkup: q.partnerMarkup.toString(),
    deposit: q.deposit.toString(),
    maturity: Math.floor(q.maturity.getTime() / 1000),
    /** Window locks: unix seconds the window opens; null for a regular lock. */
    windowStart: q.windowStart ? Math.floor(q.windowStart.getTime() / 1000) : null,
    expiry: Math.floor(q.expiry.getTime() / 1000),
    nonce: q.nonce.toString(),
    partnerId: q.partnerId,
    customer: q.customer,
    receiver: q.receiver,
    components: q.components,
    paramsVersion: q.paramsVersion,
    eip712: { digest: q.digest, signature: q.signature, signer },
  };
}

export interface RatesRequest {
  pair: (typeof PAIRS)[number];
  side: "sell_base" | "buy_base";
  usdcNotional: bigint;
  tenorsSeconds: number[];
  tier?: string;
  /** Partner markup in basis points of notional (0–500). */
  markupBps?: number;
}

export interface IndicativeRate {
  tenorSeconds: number;
  rate: bigint;
  receiveAmount: bigint;
  fee: bigint;
  deposit: bigint;
}

/**
 * Indicative prices for several tenors (GET /v1/rates): the same model, parameters, feeds and
 * venue inputs as a quote, but nothing is signed or stored and no limit is checked, so it is
 * no commitment. Feeds must still be fresh and agree.
 */
export async function indicativeRates(d: EngineDeps, r: RatesRequest) {
  const { minTenorSeconds, maxTenorSeconds } = d.config.pricing;
  for (const t of r.tenorsSeconds) {
    if (t < minTenorSeconds || t > maxTenorSeconds) {
      throw new Refusal(
        "TENOR_OUT_OF_RANGE",
        `Locks run from ${minTenorSeconds / 3600} hour to ${maxTenorSeconds / 86400} days ahead.`,
        400,
      );
    }
  }
  const { params } = await d.params.current();
  const tier = r.tier ?? "standard";
  const feeBps = params.feeTiers[tier];
  if (feeBps === undefined) {
    throw new Refusal("INVALID_REQUEST", `Unknown pricing tier "${tier}".`, 400);
  }
  const markupBps = r.markupBps ?? 0;
  if (markupBps < 0 || markupBps > 500) {
    throw new Refusal(
      "INVALID_REQUEST",
      "A partner markup can be at most 5% of the notional.",
      400,
    );
  }
  const { spot } = await readSpot(d, r.pair);
  const pairId = pairIdOf(r.pair);
  const [depth, net, fundingRate] = await Promise.all([
    d.venue.getDepth(r.pair),
    d.risk.netExposure(pairId),
    d.venue.getFundingRate(r.pair),
  ]);
  // As createQuote: signed funding, net of the forward points.
  const fundingCostBps = r.side === "sell_base" ? -fundingRate : fundingRate;
  const modelParams = {
    ...toModelParams(params, feeBps),
    fundingPerYear: signedBps(fundingCostBps),
  };
  const depthMinor = depth.bid.minor < depth.ask.minor ? depth.bid.minor : depth.ask.minor;
  // bps of notional as percent (WAD): 50 bps = 0.5%.
  const markupPercent = (BigInt(markupBps) * WAD) / 100n;
  const rates: IndicativeRate[] = r.tenorsSeconds.map((tenorSeconds) => {
    try {
      const out = priceLock(
        {
          side: r.side,
          notionalMinor: r.usdcNotional,
          tenorSeconds: BigInt(tenorSeconds),
          markupPercent,
        },
        { spot, volatility: parseWad(params.model.volatility), depthMinor, netExposureMinor: net },
        modelParams,
      );
      return {
        tenorSeconds,
        rate: out.rate,
        receiveAmount: out.receiveMinor,
        fee: out.feeMinor,
        deposit: out.depositMinor,
      };
    } catch (e) {
      if (e instanceof PricingError && e.code === "INSUFFICIENT_LIQUIDITY") {
        throw new Refusal(
          "INSUFFICIENT_LIQUIDITY",
          "The hedge venue cannot absorb this amount right now. Try a smaller amount.",
          503,
        );
      }
      if (e instanceof PricingError) throw new Refusal("INVALID_REQUEST", e.message, 400);
      throw e;
    }
  });
  return { spot, asOf: d.clock.now(), rates };
}

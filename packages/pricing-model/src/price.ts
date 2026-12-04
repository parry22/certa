import { BP, SECONDS_PER_YEAR, WAD, div, mul, sqrtWad } from "./fixed.js";

/**
 * The pricing formula (brief, Phase 2; defaults approved 2026-12-02).
 *
 *   t  = tenor in years (ACT/365)
 *   F  = S × (1 + r_quote·t) / (1 + r_base·t)                 fair forward, quote per base
 *   hedge  = venue fee + slippage(notional / depth) + funding·t
 *   buffer = k × σ × √t × (½ if the lock reduces net exposure, else 1)
 *   rate   = F × (1 − hedge − buffer)   when the customer sells base (receives quote)
 *          = F × (1 + hedge + buffer)   when the customer buys base (delivers quote)
 *   fee    = notional × feeBps (paid upfront in USDC; markup on top, partner's)
 *
 * Window locks (2026-12-04): the customer may draw down at any time in [windowStart, maturity],
 * so the forward is the one worst for the customer across the window (the pool's best case):
 * F is monotonic in t, so the worst is at one of the two ends, F(windowStart) or F(maturity),
 * the lower when the customer sells base and the higher when they buy it. Hedge cost, buffer
 * and fee are as for a regular lock to maturity (the buffer over the whole tenor).
 *
 * Every quantity is an integer. Every rounding goes against the customer by at most one
 * unit of its last place. The base asset is USDC, so `notional` is the USDC leg.
 */

export type Side = "sell_base" | "buy_base";

export interface PricingParams {
  /** Annual reference rates as WAD fractions (0.0403 → 4.03%). */
  rateBase: bigint; // USD (SOFR)
  rateQuote: bigint; // EUR (€STR)
  /** Venue fee per trade, WAD fraction (2 bps = 2n * BP). */
  venueFee: bigint;
  /** Slippage when the notional equals the visible depth, WAD fraction; linear below it. */
  slippageAtDepth: bigint;
  /** Expected funding cost per year on the hedge, WAD fraction (0 until a venue is wired). */
  fundingPerYear: bigint;
  /** Risk-buffer multiplier k (0.5 → 5e17). */
  bufferK: bigint;
  /** Fee in basis points of notional (integer). */
  feeBps: bigint;
  /** Deposit in basis points of notional (integer, within the on-chain 5–10% band). */
  depositBps: bigint;
  /**
   * LockManager's caps (`Params.maxFeeBps`, `maxDepositBps`, `maxMarkupBps`). The contract
   * bounds each amount with a floor, so a rounded-up amount at the cap would revert;
   * amounts are clamped to these. Defaults: the deployed values (100, 1000, 500).
   */
  caps?: { maxFeeBps: bigint; maxDepositBps: bigint; maxMarkupBps: bigint };
}

/** LockManager parameters as deployed (contracts/script/DeployCerta.s.sol). */
export const ONCHAIN_CAPS = { maxFeeBps: 100n, maxDepositBps: 1000n, maxMarkupBps: 500n } as const;

export interface MarketInputs {
  /** Mid spot, quote per base, WAD (EURC per USDC). */
  spot: bigint;
  /** Annualised volatility, WAD fraction (0.08 → 8%). */
  volatility: bigint;
  /** Base-asset size the hedge venue can absorb within its slippage cap, minor units. */
  depthMinor: bigint;
  /** Signed net exposure on the pair before this lock, base minor units (positive: customers net sell base). */
  netExposureMinor: bigint;
}

export interface LockRequest {
  side: Side;
  /** USDC leg, 6-decimal minor units. */
  notionalMinor: bigint;
  tenorSeconds: bigint;
  /** Partner markup as a percent of notional, WAD (0.5% → 5e15), 0 to 5%. */
  markupPercent?: bigint;
  /**
   * Window locks only: seconds from now until the window opens (0 = open now), below
   * tenorSeconds. The rate is then the worst forward for the customer across the window.
   */
  windowStartSeconds?: bigint;
}

export interface PriceBreakdown {
  t: bigint;
  /** The forward the rate is built on: for a window lock, the worse of the two below. */
  forward: bigint;
  /** Window locks only: the fair forward at the window start and at maturity. */
  window?: { tStart: bigint; forwardAtStart: bigint; forwardAtMaturity: bigint };
  venueFee: bigint;
  slippage: bigint;
  funding: bigint;
  hedgeCost: bigint;
  buffer: bigint;
  reducesExposure: boolean;
  adjustment: bigint;
  rate: bigint;
  deliverMinor: bigint;
  receiveMinor: bigint;
  feeMinor: bigint;
  markupMinor: bigint;
  depositMinor: bigint;
}

export class PricingError extends Error {
  constructor(
    readonly code: "INSUFFICIENT_LIQUIDITY" | "INVALID_REQUEST",
    message: string,
  ) {
    super(message);
  }
}

const MAX_MARKUP_PERCENT = 5n * 10n ** 18n; // 5 (percent), WAD

export function yearsOf(tenorSeconds: bigint): bigint {
  return div(tenorSeconds * WAD, SECONDS_PER_YEAR, "halfEven");
}

/** Does this lock move net exposure toward zero? */
export function reducesExposure(side: Side, notionalMinor: bigint, net: bigint): boolean {
  const after = net + (side === "sell_base" ? notionalMinor : -notionalMinor);
  const abs = (x: bigint) => (x < 0n ? -x : x);
  return abs(after) < abs(net);
}

export function priceLock(req: LockRequest, mkt: MarketInputs, p: PricingParams): PriceBreakdown {
  if (req.notionalMinor <= 0n)
    throw new PricingError("INVALID_REQUEST", "notional must be positive");
  if (req.tenorSeconds <= 0n) throw new PricingError("INVALID_REQUEST", "tenor must be positive");
  if (mkt.spot <= 0n) throw new PricingError("INVALID_REQUEST", "spot must be positive");
  const markupPercent = req.markupPercent ?? 0n;
  if (markupPercent < 0n || markupPercent > MAX_MARKUP_PERCENT) {
    throw new PricingError("INVALID_REQUEST", "markup must be between 0 and 5% of notional");
  }
  if (req.notionalMinor > mkt.depthMinor) {
    throw new PricingError(
      "INSUFFICIENT_LIQUIDITY",
      "the hedge venue cannot absorb this amount right now",
    );
  }

  const t = yearsOf(req.tenorSeconds);
  // Fair forward by covered interest parity.
  const forwardAt = (years: bigint) =>
    div(
      mkt.spot * (WAD + mul(p.rateQuote, years, "halfEven")),
      WAD + mul(p.rateBase, years, "halfEven"),
      "halfEven",
    );
  const atMaturity = forwardAt(t);
  let forward = atMaturity;
  let window: PriceBreakdown["window"];
  if (req.windowStartSeconds !== undefined) {
    const ws = req.windowStartSeconds;
    if (ws < 0n || ws >= req.tenorSeconds) {
      throw new PricingError("INVALID_REQUEST", "the window must open before maturity");
    }
    const tStart = yearsOf(ws);
    const atStart = forwardAt(tStart);
    // Worst for the customer: fewer quote units when they receive quote, more when they pay it.
    forward =
      req.side === "sell_base"
        ? atStart < atMaturity
          ? atStart
          : atMaturity
        : atStart > atMaturity
          ? atStart
          : atMaturity;
    window = { tStart, forwardAtStart: atStart, forwardAtMaturity: atMaturity };
  }

  // Hedge cost and risk buffer, as fractions of the rate.
  const slippage = div(p.slippageAtDepth * req.notionalMinor, mkt.depthMinor, "ceil");
  const funding = mul(p.fundingPerYear, t, "ceil");
  const hedgeCost = p.venueFee + slippage + funding;
  const reduces = reducesExposure(req.side, req.notionalMinor, mkt.netExposureMinor);
  let buffer = mul(mul(p.bufferK, mkt.volatility, "ceil"), sqrtWad(t), "ceil");
  if (reduces) buffer = div(buffer, 2n, "ceil");
  const adjustment = hedgeCost + buffer;
  if (adjustment >= WAD) throw new PricingError("INVALID_REQUEST", "costs exceed the rate");

  // Against the customer: fewer quote units when they receive quote, more when they deliver.
  const rate =
    req.side === "sell_base"
      ? mul(forward, WAD - adjustment, "floor")
      : mul(forward, WAD + adjustment, "ceil");

  const quoteLeg =
    req.side === "sell_base"
      ? mul(req.notionalMinor, rate, "floor") // customer receives
      : mul(req.notionalMinor, rate, "ceil"); // customer delivers
  const [deliverMinor, receiveMinor] =
    req.side === "sell_base" ? [req.notionalMinor, quoteLeg] : [quoteLeg, req.notionalMinor];

  // Rounded up (against the customer by at most one minor unit), then clamped to the
  // on-chain cap, which LockManager computes with a floor.
  const caps = p.caps ?? ONCHAIN_CAPS;
  const n = req.notionalMinor;
  const capped = (amount: bigint, capBps: bigint) => {
    const cap = div(n * capBps, 10_000n, "floor");
    return amount > cap ? cap : amount;
  };
  const feeMinor = capped(div(n * p.feeBps, 10_000n, "ceil"), caps.maxFeeBps);
  const depositMinor = capped(div(n * p.depositBps, 10_000n, "ceil"), caps.maxDepositBps);
  // Partner markup: percent of notional (up to 8 decimals), in minor units.
  const markupMinor = capped(div(n * markupPercent, 100n * WAD, "ceil"), caps.maxMarkupBps);

  return {
    t,
    forward,
    ...(window ? { window } : {}),
    venueFee: p.venueFee,
    slippage,
    funding,
    hedgeCost,
    buffer,
    reducesExposure: reduces,
    adjustment,
    rate,
    deliverMinor,
    receiveMinor,
    feeMinor,
    markupMinor,
    depositMinor,
  };
}

/** Approved defaults (2026-12-02), with the latest €STR and SOFR prints as reference rates. */
export const DEFAULT_PARAMS: PricingParams = {
  rateBase: 403n * BP, // SOFR 4.03% (NY Fed, 30 Nov 2026)
  rateQuote: 2445n * (BP / 10n), // €STR 2.445% (ECB, 30 Nov 2026)
  venueFee: 2n * BP,
  slippageAtDepth: 10n * BP,
  fundingPerYear: 0n,
  bufferK: WAD / 10n, // k = 0.1 (decision 2026-12-02)
  feeBps: 30n,
  depositBps: 500n,
};

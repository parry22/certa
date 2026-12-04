/**
 * Deterministic mocks. Same inputs + same scenario + same clock → same outputs.
 */
import { divRound, money, parseMoney, type Money, type Rate } from "@certa/money";
import type { Pair } from "@certa/types";
import type { Clock } from "./clock.js";
import type {
  EmailMessage,
  EmailSender,
  FundingPayment,
  FxVenue,
  KybCase,
  KybProvider,
  PriceFeed,
  PriceQuote,
  ScreeningRisk,
  VenueAccount,
  VenueDepth,
  VenueOrder,
  VenuePosition,
  VenueSide,
  WalletScreening,
  YieldSource,
} from "./interfaces.js";
import type { Scenario } from "./scenario.js";

export const MOCK = Symbol.for("certa.adapter.mock");

export class AdapterUnavailableError extends Error {
  override name = "AdapterUnavailableError";
}

function scaleRate(rate: Rate, num: bigint, den: bigint): Rate {
  return { ...rate, scaled: divRound(rate.scaled * num, den, "halfEven") };
}

export class MockPriceFeed implements PriceFeed {
  readonly [MOCK] = true;
  constructor(
    private readonly scenario: Scenario,
    readonly source: string,
    private readonly baseRates: Record<Pair, Rate>,
  ) {}

  /**
   * While the feed is frozen by a "feedStale" step, both price and timestamp are those
   * at the freeze time: later move and skew steps only show once it is live again.
   */
  async getPrice(pair: Pair): Promise<PriceQuote> {
    const staleAt = this.scenario.feedStaleSince(this.source);
    const t = staleAt ?? this.scenario.elapsedMs();
    const [num, den] = this.scenario.moveFactor(pair, t);
    let rate = scaleRate(this.baseRates[pair], num, den);
    const skew = this.scenario.feedSkewBps(this.source, t);
    if (skew !== 0) rate = scaleRate(rate, BigInt(10_000 + skew), 10_000n);
    const updatedAt =
      staleAt === null
        ? this.scenario.clock.now()
        : new Date(this.scenario.startTime().getTime() + staleAt);
    return { pair, rate, source: this.source, updatedAt };
  }
}

export interface MockVenueOptions {
  /** Venue name; scenario steps can take one venue down by it. */
  name?: string;
  /** Taker fee, basis points of the filled size. */
  feeBps?: bigint;
  /** Annualised funding, basis points (to 0.001 bp): positive means longs pay shorts. */
  fundingBps?: number;
  /** Size per side the book holds; the price walks linearly to the slippage cap across it. */
  depth?: Money;
  /** Price impact at full depth, basis points (linear below it). */
  slippageAtDepthBps?: bigint;
  /** This venue's mid relative to the price feed, basis points (to make venues differ). */
  midOffsetBps?: bigint;
  initialMargin?: Money;
  /** Equity under this share of the position (bps) liquidates it at mid. */
  maintenanceMarginBps?: bigint;
  /**
   * Initial margin (bps of the position): orders that grow the position and margin
   * withdrawals must leave equity at or above it.
   */
  initialMarginBps?: bigint;
}

const YEAR_MS_BIG = 365n * 24n * 3_600_000n;
/** Funding accrues in milli-bps × ms; this converts it to minor units. */
const FUNDING_DEN = 10_000_000n * YEAR_MS_BIG;
const HOUR_MS = 3_600_000;

/** Floor division for signed bigints (bigint `/` truncates toward zero). */
function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
}
const absBig = (x: bigint) => (x < 0n ? -x : x);

interface MockPos {
  size: bigint;
  entry: bigint; // WAD, 0 when flat
}

/**
 * A deterministic perp-style venue. Orders are immediate-or-cancel against a linear book:
 * buying `q` of base moves the price from mid up by `slippageAtDepth × q / depth`, so the
 * average fill is mid × (1 ± slippage × size / (2 × depth)). A limit fills only the part of
 * the order whose marginal price stays inside it. Positions carry a size-weighted entry;
 * P&L is in USDC: a long base position S entered at e is worth S × (mid − e) / mid.
 * Funding accrues continuously on the open position and is paid into margin each hour.
 */
export class MockVenue implements FxVenue {
  readonly [MOCK] = true;
  readonly name: string;
  readonly orders: VenueOrder[] = [];
  readonly fundingPayments: FundingPayment[] = [];
  /** Number of positions closed by liquidation. */
  liquidations = 0;
  #positions = new Map<Pair, MockPos>();
  #margin: bigint;
  #realised = 0n;
  #fees = 0n;
  #funding = 0n;
  /** Funding accrued per pair since the last hourly payment, scaled by 10^4 × ms-per-year. */
  #fundingPending = new Map<Pair, bigint>();
  #accruedToMs: number;
  #seq = 0;
  readonly #feeBps: bigint;
  readonly #fundingBps: number;
  /** The funding rate in thousandths of a basis point, for exact integer accrual. */
  readonly #fundingMilliBps: bigint;
  readonly #depth: bigint;
  readonly #slipBps: bigint;
  readonly #midOffsetBps: bigint;
  readonly #maintenanceBps: bigint;
  readonly #initialBps: bigint;

  constructor(
    private readonly scenario: Scenario,
    private readonly priceFeed: PriceFeed,
    opts: MockVenueOptions = {},
  ) {
    this.name = opts.name ?? "mock-venue";
    this.#feeBps = opts.feeBps ?? 2n;
    this.#fundingBps = opts.fundingBps ?? -150;
    this.#fundingMilliBps = BigInt(Math.round(this.#fundingBps * 1000));
    this.#depth = (opts.depth ?? parseMoney("2000000", "USDC")).minor;
    this.#slipBps = opts.slippageAtDepthBps ?? 10n;
    this.#midOffsetBps = opts.midOffsetBps ?? 0n;
    this.#margin = (opts.initialMargin ?? parseMoney("0", "USDC")).minor;
    this.#maintenanceBps = opts.maintenanceMarginBps ?? 500n;
    this.#initialBps = opts.initialMarginBps ?? 1000n;
    this.#accruedToMs = scenario.clock.now().getTime();
  }

  #up(): void {
    if (this.scenario.venueDown(this.name)) {
      throw new AdapterUnavailableError(`${this.name} is unreachable`);
    }
  }

  async #mid(pair: Pair): Promise<bigint> {
    const { rate } = await this.priceFeed.getPrice(pair);
    return divRound(rate.scaled * (10_000n + this.#midOffsetBps), 10_000n, "halfEven");
  }

  /** Accrue funding up to now (position is constant since the last call) and check margin. */
  async #settle(): Promise<void> {
    const now = this.scenario.clock.now().getTime();
    if (now > this.#accruedToMs) {
      let from = this.#accruedToMs;
      while (from < now) {
        const nextHour = (Math.floor(from / HOUR_MS) + 1) * HOUR_MS;
        const to = Math.min(nextHour, now);
        for (const [pair, pos] of this.#positions) {
          // Positive funding: longs pay. Received amount is −size × rate × time.
          const accrued = -pos.size * this.#fundingMilliBps * BigInt(to - from);
          this.#fundingPending.set(pair, (this.#fundingPending.get(pair) ?? 0n) + accrued);
        }
        if (to === nextHour) this.#payFunding(new Date(to));
        from = to;
      }
      this.#accruedToMs = now;
    }
    await this.#liquidateIfNeeded();
  }

  #payFunding(at: Date): void {
    for (const [pair, pending] of this.#fundingPending) {
      const amount = floorDiv(pending, FUNDING_DEN);
      if (amount === 0n) continue;
      this.#fundingPending.set(pair, pending - amount * FUNDING_DEN);
      this.#margin += amount;
      this.#funding += amount;
      this.fundingPayments.push({ pair, amountMinor: amount, at });
    }
  }

  async #unrealised(): Promise<bigint> {
    let total = 0n;
    for (const [pair, pos] of this.#positions) {
      if (pos.size === 0n) continue;
      const mid = await this.#mid(pair);
      total += floorDiv(pos.size * (mid - pos.entry), mid);
    }
    return total;
  }

  #notional(): bigint {
    let n = 0n;
    for (const [, pos] of this.#positions) n += absBig(pos.size);
    return n;
  }

  async #liquidateIfNeeded(): Promise<void> {
    const notional = this.#notional();
    if (notional === 0n) return;
    const equity = this.#margin + (await this.#unrealised());
    if (equity * 10_000n >= notional * this.#maintenanceBps) return;
    for (const [pair, pos] of this.#positions) {
      if (pos.size === 0n) continue;
      const mid = await this.#mid(pair);
      this.#apply(pair, -pos.size, mid);
    }
    this.liquidations += 1;
  }

  /** Apply a signed trade of `delta` base at `price`, realising P&L on any part it closes. */
  #apply(pair: Pair, delta: bigint, price: bigint): void {
    const pos = this.#positions.get(pair) ?? { size: 0n, entry: 0n };
    let { size, entry } = pos;
    if (size === 0n || size > 0n === delta > 0n) {
      const total = absBig(size) + absBig(delta);
      entry = divRound(absBig(size) * entry + absBig(delta) * price, total, "halfEven");
      size += delta;
    } else {
      const closing = absBig(delta) < absBig(size) ? absBig(delta) : absBig(size);
      const signed = size > 0n ? closing : -closing;
      const pnl = floorDiv(signed * (price - entry), price);
      this.#realised += pnl;
      this.#margin += pnl;
      size += delta;
      if (size === 0n) entry = 0n;
      else if (size > 0n !== pos.size > 0n) entry = price; // flipped: the rest opens at price
    }
    this.#positions.set(pair, { size, entry });
  }

  async getPosition(pair: Pair): Promise<VenuePosition> {
    this.#up();
    await this.#settle();
    const pos = this.#positions.get(pair);
    if (!pos || pos.size === 0n) return { pair, sizeMinor: 0n, entryRate: null };
    return {
      pair,
      sizeMinor: pos.size,
      entryRate: { scaled: pos.entry, base: "USDC", quote: "EURC" },
    };
  }

  async placeOrder(o: {
    pair: Pair;
    side: VenueSide;
    size: Money;
    limitRate?: Rate;
  }): Promise<VenueOrder> {
    this.#up();
    if (o.size.currency !== "USDC" || o.size.minor <= 0n)
      throw new Error("Order size must be positive USDC");
    await this.#settle();
    const id = `${this.name}-order-${++this.#seq}`;
    const mid = await this.#mid(o.pair);
    const buy = o.side === "buy";
    // Largest size whose marginal price stays within the limit (and the book's depth).
    let max = this.#depth;
    if (o.limitRate !== undefined) {
      const room = buy ? o.limitRate.scaled - mid : mid - o.limitRate.scaled;
      const byLimit = room <= 0n ? 0n : (this.#depth * room * 10_000n) / (mid * this.#slipBps);
      if (byLimit < max) max = byLimit;
    }
    const fill = o.size.minor < max ? o.size.minor : max;
    if (fill === 0n) {
      const none: VenueOrder = {
        id,
        pair: o.pair,
        side: o.side,
        size: o.size,
        status: "cancelled",
        filled: money(0n, "USDC"),
        fillRate: null,
        fee: money(0n, "USDC"),
      };
      this.orders.push(none);
      return none;
    }
    // Like a real venue, refuse an order that grows the position beyond what margin covers
    // (initial margin); an order that only reduces it is always accepted.
    const pos = this.#positions.get(o.pair)?.size ?? 0n;
    const after = pos + (buy ? fill : -fill);
    const grows = absBig(after) > absBig(pos);
    if (grows) {
      const notionalAfter = this.#notional() - absBig(pos) + absBig(after);
      const feeEst = divRound(fill * this.#feeBps, 10_000n, "ceil");
      const equity = this.#margin + (await this.#unrealised()) - feeEst;
      if (equity * 10_000n < notionalAfter * this.#initialBps) {
        const refused: VenueOrder = {
          id,
          pair: o.pair,
          side: o.side,
          size: o.size,
          status: "failed",
          filled: money(0n, "USDC"),
          fillRate: null,
          fee: money(0n, "USDC"),
        };
        this.orders.push(refused);
        return refused;
      }
    }
    const den = 20_000n * this.#depth;
    const impact = this.#slipBps * fill;
    const avg = buy
      ? divRound(mid * (den + impact), den, "ceil")
      : divRound(mid * (den - impact), den, "floor");
    const fee = divRound(fill * this.#feeBps, 10_000n, "ceil");
    this.#margin -= fee;
    this.#fees -= fee;
    this.#apply(o.pair, buy ? fill : -fill, avg);
    const order: VenueOrder = {
      id,
      pair: o.pair,
      side: o.side,
      size: o.size,
      status: fill === o.size.minor ? "filled" : "cancelled",
      filled: money(fill, "USDC"),
      fillRate: { scaled: avg, base: "USDC", quote: "EURC" },
      fee: money(fee, "USDC"),
    };
    this.orders.push(order);
    return order;
  }

  async cancelOrder(orderId: string): Promise<void> {
    this.#up();
    const order = this.orders.find((x) => x.id === orderId);
    if (!order) throw new Error(`Unknown order ${orderId}`);
    if (order.status === "placed") order.status = "cancelled";
  }

  async getMargin(): Promise<Money> {
    this.#up();
    await this.#settle();
    return money(this.#margin, "USDC");
  }

  async addMargin(amount: Money): Promise<void> {
    this.#up();
    if (amount.currency !== "USDC" || amount.minor <= 0n)
      throw new Error("Margin must be positive USDC");
    await this.#settle();
    this.#margin += amount.minor;
  }

  async withdrawMargin(amount: Money): Promise<void> {
    this.#up();
    if (amount.currency !== "USDC" || amount.minor <= 0n)
      throw new Error("Margin must be positive USDC");
    await this.#settle();
    const equity = this.#margin + (await this.#unrealised());
    const required = divRound(this.#notional() * this.#initialBps, 10_000n, "ceil");
    if (amount.minor > this.#margin || equity - amount.minor < required) {
      throw new Error(`${this.name}: withdrawal would leave too little margin`);
    }
    this.#margin -= amount.minor;
  }

  async getAccount(): Promise<VenueAccount> {
    this.#up();
    await this.#settle();
    return {
      margin: money(this.#margin, "USDC"),
      unrealisedPnlMinor: await this.#unrealised(),
      totals: {
        realisedPnlMinor: this.#realised,
        feesMinor: this.#fees,
        fundingMinor: this.#funding,
      },
    };
  }

  async getMid(pair: Pair): Promise<Rate> {
    this.#up();
    return { scaled: await this.#mid(pair), base: "USDC", quote: "EURC" };
  }

  async getFeeBps(): Promise<number> {
    this.#up();
    return Number(this.#feeBps);
  }

  async getFundingRate(_pair: Pair): Promise<number> {
    this.#up();
    return this.#fundingBps;
  }

  async getFundingPayments(since: Date): Promise<FundingPayment[]> {
    this.#up();
    await this.#settle();
    return this.fundingPayments.filter((p) => p.at.getTime() >= since.getTime());
  }

  async getDepth(pair: Pair): Promise<VenueDepth> {
    this.#up();
    const d = money(this.#depth, "USDC");
    return { pair, bid: d, ask: d };
  }
}

/**
 * Approves after `approveAfterMs`; companies whose name contains "REJECT" are rejected. The
 * case id carries everything (customer, start, delay, verdict), so any instance can read a
 * case another started: the API starts checks and the keeper polls them.
 */
export class MockKyb implements KybProvider {
  readonly [MOCK] = true;

  constructor(
    private readonly clock: Clock,
    private readonly approveAfterMs = 5 * 60_000,
  ) {}

  async startCheck(input: {
    customerId: string;
    company: string;
    country: string;
  }): Promise<KybCase> {
    const now = this.clock.now();
    const decideAt = now.getTime() + this.approveAfterMs;
    const verdict = input.company.includes("REJECT") ? "r" : "a";
    const caseId = `mock-kyb.${decideAt}.${verdict}.${Buffer.from(input.customerId).toString("base64url")}`;
    return { caseId, customerId: input.customerId, status: "kyb_pending", updatedAt: now };
  }

  async getCase(caseId: string): Promise<KybCase> {
    const m = /^mock-kyb\.(\d+)\.([ar])\.([A-Za-z0-9_-]+)$/.exec(caseId);
    if (!m) throw new Error(`Unknown KYB case ${caseId}`);
    const decideAt = Number(m[1]);
    const customerId = Buffer.from(m[3]!, "base64url").toString();
    const now = this.clock.now();
    if (now.getTime() < decideAt) {
      return { caseId, customerId, status: "kyb_pending", updatedAt: now };
    }
    return {
      caseId,
      customerId,
      status: m[2] === "r" ? "rejected" : "approved",
      updatedAt: new Date(decideAt),
    };
  }
}

export class MockWalletScreening implements WalletScreening {
  readonly [MOCK] = true;
  readonly #lists: Map<string, ScreeningRisk>;

  constructor(lists: { blocked?: string[]; high?: string[] } = {}) {
    this.#lists = new Map();
    for (const a of lists.high ?? []) this.#lists.set(a.toLowerCase(), "high");
    for (const a of lists.blocked ?? []) this.#lists.set(a.toLowerCase(), "blocked");
  }

  async screen(address: string) {
    const risk = this.#lists.get(address.toLowerCase()) ?? "low";
    return { address, risk, reasons: risk === "low" ? [] : [`mock ${risk} list`] };
  }
}

/** Messages the mock keeps; older ones are dropped. */
export const MOCK_EMAIL_OUTBOX_LIMIT = 100;

/**
 * Keeps the last `limit` messages in memory, for tests and local runs. Bounded, because a
 * long-running process (the hosted sandbox) behind a public route would otherwise grow it
 * until it runs out of memory.
 */
export class MockEmail implements EmailSender {
  readonly [MOCK] = true;
  readonly outbox: Array<EmailMessage & { id: string }> = [];
  #sent = 0;

  constructor(private readonly limit = MOCK_EMAIL_OUTBOX_LIMIT) {}

  async send(message: EmailMessage): Promise<{ id: string }> {
    // Numbered by messages ever sent, so ids stay unique after old ones are dropped.
    const id = `mock-email-${++this.#sent}`;
    this.outbox.push({ ...message, id });
    if (this.outbox.length > this.limit) this.outbox.splice(0, this.outbox.length - this.limit);
    return { id };
  }
}

const YEAR_MS = 365n * 24n * 3_600_000n;
/** Interest is tracked exactly as minor units × 10^4 bps × ms-per-year. */
const INTEREST_DEN = 10_000n * YEAR_MS;

/**
 * Simple (non-compounding) interest at a fixed APY, driven by the clock: interest
 * accrues on principal only, linearly in elapsed time, and is never added to principal.
 * `balance()` is a pure read, so the result does not depend on how often it is polled.
 * Deposits and withdrawals settle the interest accrued so far (kept exactly, unrounded)
 * before changing principal; withdrawals take accrued interest first, then principal.
 * Balances are rounded down to whole minor units only when read.
 */
export class MockYieldSource implements YieldSource {
  readonly [MOCK] = true;
  readonly name = "mock-yield";
  #principal = 0n;
  /** Interest settled at the last principal change, scaled by INTEREST_DEN. */
  #settled = 0n;
  /** When principal last changed. */
  #sinceMs: number;

  constructor(
    private readonly clock: Clock,
    private readonly apy = 450,
  ) {
    this.#sinceMs = clock.now().getTime();
  }

  /** Interest accrued up to now, scaled by INTEREST_DEN. Does not change state. */
  #interestScaled(): bigint {
    const elapsed = BigInt(this.clock.now().getTime() - this.#sinceMs);
    return this.#settled + this.#principal * BigInt(this.apy) * elapsed;
  }

  #settle(): void {
    this.#settled = this.#interestScaled();
    this.#sinceMs = this.clock.now().getTime();
  }

  #assertUsdc(amount: Money): void {
    if (amount.currency !== "USDC" || amount.minor <= 0n) {
      throw new Error("Yield-source amounts must be positive USDC");
    }
  }

  async deposit(amount: Money): Promise<void> {
    this.#assertUsdc(amount);
    this.#settle();
    this.#principal += amount.minor;
  }

  async withdraw(amount: Money): Promise<void> {
    this.#assertUsdc(amount);
    this.#settle();
    const interest = this.#settled / INTEREST_DEN; // whole minor units available
    if (amount.minor > this.#principal + interest) {
      throw new Error("Insufficient yield-source balance");
    }
    const fromInterest = amount.minor < interest ? amount.minor : interest;
    this.#settled -= fromInterest * INTEREST_DEN;
    this.#principal -= amount.minor - fromInterest;
  }

  async balance(): Promise<Money> {
    return money(this.#principal + this.#interestScaled() / INTEREST_DEN, "USDC");
  }

  async apyBps(): Promise<number> {
    return this.apy;
  }
}

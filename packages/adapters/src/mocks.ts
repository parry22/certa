/**
 * Deterministic mocks. Same inputs + same scenario + same clock → same outputs.
 */
import {
  addMoney,
  applyBps,
  compareMoney,
  divRound,
  money,
  parseMoney,
  subMoney,
  type Money,
  type Rate,
} from "@certa/money";
import type { Pair } from "@certa/types";
import type { Clock } from "./clock.js";
import type {
  EmailMessage,
  EmailSender,
  FxVenue,
  KybCase,
  KybProvider,
  PriceFeed,
  PriceQuote,
  ScreeningRisk,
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
  feeBps?: bigint;
  fundingBps?: number;
  depth?: Money;
  initialMargin?: Money;
}

export class MockVenue implements FxVenue {
  readonly [MOCK] = true;
  readonly name = "mock-venue";
  readonly orders: VenueOrder[] = [];
  #positions = new Map<Pair, VenuePosition>();
  #margin: Money;
  #seq = 0;
  readonly #feeBps: bigint;
  readonly #fundingBps: number;
  readonly #depth: Money;

  constructor(
    private readonly scenario: Scenario,
    private readonly priceFeed: PriceFeed,
    opts: MockVenueOptions = {},
  ) {
    this.#feeBps = opts.feeBps ?? 2n;
    this.#fundingBps = opts.fundingBps ?? -150;
    this.#depth = opts.depth ?? parseMoney("2000000", "USDC");
    this.#margin = opts.initialMargin ?? parseMoney("0", "USDC");
  }

  #up(): void {
    if (this.scenario.venueDown()) throw new AdapterUnavailableError(`${this.name} is unreachable`);
  }

  async getPosition(pair: Pair): Promise<VenuePosition> {
    this.#up();
    return this.#positions.get(pair) ?? { pair, sizeMinor: 0n, entryRate: null };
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
    const id = `mock-order-${++this.#seq}`;
    const { rate } = await this.priceFeed.getPrice(o.pair);
    const fee = applyBps(o.size, this.#feeBps, "ceil");
    const limitBreached =
      o.limitRate !== undefined &&
      (o.side === "buy" ? rate.scaled > o.limitRate.scaled : rate.scaled < o.limitRate.scaled);
    if (compareMoney(o.size, this.#depth) > 0 || limitBreached) {
      const failed: VenueOrder = {
        id,
        pair: o.pair,
        side: o.side,
        size: o.size,
        status: "failed",
        fillRate: null,
        fee: money(0n, "USDC"),
      };
      this.orders.push(failed);
      return failed;
    }
    const pos = await this.getPosition(o.pair);
    const delta = o.side === "buy" ? o.size.minor : -o.size.minor;
    this.#positions.set(o.pair, {
      pair: o.pair,
      sizeMinor: pos.sizeMinor + delta,
      entryRate: rate,
    });
    this.#margin = subMoney(this.#margin, fee);
    const filled: VenueOrder = {
      id,
      pair: o.pair,
      side: o.side,
      size: o.size,
      status: "filled",
      fillRate: rate,
      fee,
    };
    this.orders.push(filled);
    return filled;
  }

  async cancelOrder(orderId: string): Promise<void> {
    this.#up();
    const order = this.orders.find((x) => x.id === orderId);
    if (!order) throw new Error(`Unknown order ${orderId}`);
    if (order.status === "placed") order.status = "cancelled";
  }

  async getMargin(): Promise<Money> {
    this.#up();
    return this.#margin;
  }

  async addMargin(amount: Money): Promise<void> {
    this.#up();
    this.#margin = addMoney(this.#margin, amount);
  }

  async getFundingRate(_pair: Pair): Promise<number> {
    this.#up();
    return this.#fundingBps;
  }

  async getDepth(pair: Pair): Promise<VenueDepth> {
    this.#up();
    return { pair, bid: this.#depth, ask: this.#depth };
  }
}

/** Approves after `approveAfterMs`; companies whose name contains "REJECT" are rejected. */
export class MockKyb implements KybProvider {
  readonly [MOCK] = true;
  #cases = new Map<string, { c: KybCase; startedMs: number; reject: boolean }>();
  #seq = 0;

  constructor(
    private readonly clock: Clock,
    private readonly approveAfterMs = 5 * 60_000,
  ) {}

  async startCheck(input: {
    customerId: string;
    company: string;
    country: string;
  }): Promise<KybCase> {
    const caseId = `mock-kyb-${++this.#seq}`;
    const c: KybCase = {
      caseId,
      customerId: input.customerId,
      status: "kyb_pending",
      updatedAt: this.clock.now(),
    };
    this.#cases.set(caseId, {
      c,
      startedMs: this.clock.now().getTime(),
      reject: input.company.includes("REJECT"),
    });
    return { ...c };
  }

  async getCase(caseId: string): Promise<KybCase> {
    const entry = this.#cases.get(caseId);
    if (!entry) throw new Error(`Unknown KYB case ${caseId}`);
    const now = this.clock.now();
    if (
      entry.c.status === "kyb_pending" &&
      now.getTime() - entry.startedMs >= this.approveAfterMs
    ) {
      entry.c = { ...entry.c, status: entry.reject ? "rejected" : "approved", updatedAt: now };
    }
    return { ...entry.c };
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

export class MockEmail implements EmailSender {
  readonly [MOCK] = true;
  readonly outbox: Array<EmailMessage & { id: string }> = [];

  async send(message: EmailMessage): Promise<{ id: string }> {
    const id = `mock-email-${this.outbox.length + 1}`;
    this.outbox.push({ ...message, id });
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

/**
 * Every outside dependency sits behind one of these interfaces. Mocks implement them
 * deterministically for tests and local runs; real adapters are added later, one at a
 * time, only after access and terms are confirmed.
 */
import type { Money, Rate } from "@certa/money";
import type { Pair } from "@certa/types";

export interface PriceQuote {
  pair: Pair;
  rate: Rate;
  source: string;
  updatedAt: Date;
}

/** One price source (e.g. Chainlink on Arc, Circle StableFX). */
export interface PriceFeed {
  readonly source: string;
  getPrice(pair: Pair): Promise<PriceQuote>;
}

export type VenueSide = "buy" | "sell";

export interface VenueOrder {
  id: string;
  pair: Pair;
  side: VenueSide;
  /** Size asked for, in the pair's base asset (USDC). */
  size: Money;
  /**
   * Orders are immediate-or-cancel: "filled" when all of `size` filled, "cancelled" when
   * part (or none) filled and the rest was cancelled at the limit, "failed" when refused.
   */
  status: "placed" | "filled" | "cancelled" | "failed";
  /** How much of `size` filled (USDC). */
  filled: Money;
  /** Size-weighted average fill rate, or null if nothing filled. */
  fillRate: Rate | null;
  fee: Money;
}

export interface VenuePosition {
  pair: Pair;
  /** Signed size in base asset minor units: positive = long base. */
  sizeMinor: bigint;
  /** Size-weighted average entry rate of the open position. */
  entryRate: Rate | null;
}

export interface VenueDepth {
  pair: Pair;
  /** Base-asset size available within the slippage cap on each side. */
  bid: Money;
  ask: Money;
}

/** What the venue account holds, in USDC minor units. */
export interface VenueAccount {
  /** Collateral posted, after realised P&L, fees and funding. */
  margin: Money;
  /** Unrealised P&L on open positions at the venue's mark, signed. */
  unrealisedPnlMinor: bigint;
  /** Running totals since the account opened (signed: positive = received). */
  totals: { realisedPnlMinor: bigint; feesMinor: bigint; fundingMinor: bigint };
}

export interface FundingPayment {
  pair: Pair;
  /** Signed USDC minor units: negative = paid. */
  amountMinor: bigint;
  at: Date;
}

/** FX futures / perps venue (edgeX, Hibachi). */
export interface FxVenue {
  readonly name: string;
  getPosition(pair: Pair): Promise<VenuePosition>;
  /** Immediate-or-cancel; with `limitRate`, fills only at or better than the limit. */
  placeOrder(order: {
    pair: Pair;
    side: VenueSide;
    size: Money;
    limitRate?: Rate;
  }): Promise<VenueOrder>;
  cancelOrder(orderId: string): Promise<void>;
  getMargin(): Promise<Money>;
  addMargin(amount: Money): Promise<void>;
  /** Move free margin back out (never below what open positions need). */
  withdrawMargin(amount: Money): Promise<void>;
  getAccount(): Promise<VenueAccount>;
  /** Mid rate the venue marks positions at. */
  getMid(pair: Pair): Promise<Rate>;
  /** Taker fee in basis points. */
  getFeeBps(): Promise<number>;
  /** Annualised funding rate in basis points (signed: positive = longs pay). */
  getFundingRate(pair: Pair): Promise<number>;
  getFundingPayments(since: Date): Promise<FundingPayment[]>;
  getDepth(pair: Pair): Promise<VenueDepth>;
}

export type KybStatus = "kyb_pending" | "approved" | "rejected";

export interface KybCase {
  caseId: string;
  customerId: string;
  status: KybStatus;
  updatedAt: Date;
}

export interface KybProvider {
  startCheck(input: { customerId: string; company: string; country: string }): Promise<KybCase>;
  getCase(caseId: string): Promise<KybCase>;
}

export type ScreeningRisk = "low" | "medium" | "high" | "blocked";

export interface WalletScreening {
  screen(address: string): Promise<{ address: string; risk: ScreeningRisk; reasons: string[] }>;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<{ id: string }>;
}

/** Where idle pool cash earns yield (Circle Earn Kit / USYC). */
export interface YieldSource {
  readonly name: string;
  deposit(amount: Money): Promise<void>;
  withdraw(amount: Money): Promise<void>;
  balance(): Promise<Money>;
  /** Current annual yield in basis points. */
  apyBps(): Promise<number>;
}

export interface Adapters {
  priceFeeds: PriceFeed[];
  fxVenue: FxVenue;
  kyb: KybProvider;
  walletScreening: WalletScreening;
  email: EmailSender;
  yieldSource: YieldSource;
}

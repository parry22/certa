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
  /** Size in the pair's base asset (USDC). */
  size: Money;
  status: "placed" | "filled" | "cancelled" | "failed";
  fillRate: Rate | null;
  fee: Money;
}

export interface VenuePosition {
  pair: Pair;
  /** Signed size in base asset minor units: positive = long base. */
  sizeMinor: bigint;
  entryRate: Rate | null;
}

export interface VenueDepth {
  pair: Pair;
  /** Base-asset size available within the slippage cap on each side. */
  bid: Money;
  ask: Money;
}

/** FX futures / perps venue (edgeX, Hibachi). */
export interface FxVenue {
  readonly name: string;
  getPosition(pair: Pair): Promise<VenuePosition>;
  placeOrder(order: {
    pair: Pair;
    side: VenueSide;
    size: Money;
    limitRate?: Rate;
  }): Promise<VenueOrder>;
  cancelOrder(orderId: string): Promise<void>;
  getMargin(): Promise<Money>;
  addMargin(amount: Money): Promise<void>;
  /** Annualised funding rate in basis points (signed). */
  getFundingRate(pair: Pair): Promise<number>;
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

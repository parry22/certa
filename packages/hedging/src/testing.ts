/**
 * Test helpers shared by the unit tests and the acceptance simulation. Not exported from the
 * package entry point.
 */
import {
  MOCK_BASE_RATES,
  MockPriceFeed,
  MockVenue,
  Scenario,
  SimClock,
  type MockVenueOptions,
  type ScenarioStep,
} from "@certa/adapters";
import { loadConfig, type CertaConfig } from "@certa/config";
import { parseMoney } from "@certa/money";
import type { Pair } from "@certa/types";
import type { Address, Hex } from "viem";
import type { HedgeVaultPort } from "./chain.js";
import type { ChainParams, ChainParamsReader } from "./config-check.js";
import type { LockSide, LockView } from "./exposure.js";
import type { RiskActions } from "./risk-monitor.js";
import type { RiskEventRecord } from "./stores.js";

/** The local profile's defaults (no environment needed beyond the two URLs). */
export const CONFIG = loadConfig({ DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" });
const DEFAULTS = CONFIG;

export const PAIR: Pair = "USDC/EURC";
export const CHAIN = 5042002;
export const USDC = 1_000_000n;
/** 0.918 EURC per USDC, 18 decimals (the mock base rate). */
export const MID0 = MOCK_BASE_RATES[PAIR].scaled;
const WAD = 10n ** 18n;

let seq = 0;
/** A lock of `usdc` whole dollars at the base mid, fee 10 bps. */
export function lock(
  side: LockSide,
  usdc: bigint,
  openedAt: Date,
  over: Partial<LockView> = {},
): LockView {
  const usdcNotional = usdc * USDC;
  return {
    key: `${CHAIN}:${++seq}`,
    pair: PAIR,
    side,
    status: "active",
    usdcNotional,
    eurcAmount: (usdcNotional * MID0) / WAD,
    fee: usdcNotional / 1000n,
    // LockManager reserves 10% of the USDC leg in the pool.
    reserve: usdcNotional / 10n,
    openedAt,
    maturity: new Date(openedAt.getTime() + 30 * 86_400_000),
    closedAt: null,
    ...over,
  };
}

export function market(
  steps: Array<string | ScenarioStep> = [],
  start = "2026-03-02T00:00:00.000Z",
) {
  const clock = new SimClock(start);
  const scenario = new Scenario(clock, steps);
  const feeds = [
    new MockPriceFeed(scenario, "chainlink", MOCK_BASE_RATES),
    new MockPriceFeed(scenario, "stablefx", MOCK_BASE_RATES),
  ];
  const venue = (opts: MockVenueOptions = {}) =>
    new MockVenue(scenario, feeds[0]!, {
      initialMargin: parseMoney("1000000", "USDC"),
      fundingBps: 0,
      ...opts,
    });
  return { clock, scenario, feeds, venue };
}

export const HEDGE_OPTIONS = {
  thresholdMinor: BigInt(DEFAULTS.hedging.rebalanceThresholdUsdcMinor),
  maxChildMinor: BigInt(DEFAULTS.hedging.maxChildOrderUsdcMinor),
  slippageCapBps: DEFAULTS.hedging.slippageCapBps,
};

export const MARGIN_OPTIONS = {
  floorBps: DEFAULTS.hedging.marginFloorBps,
  targetBps: DEFAULTS.hedging.marginTargetBps,
  ceilingBps: DEFAULTS.hedging.marginCeilingBps,
  minMarginMinor: BigInt(DEFAULTS.hedging.minVenueMarginUsdcMinor),
};

/** Records every action, for assertions. */
export class RecordingActions implements RiskActions {
  readonly calls: Array<{ kind: string; at?: string; detail: string }> = [];
  paused = false;
  widened = false;
  pauseFails = false;
  /** Every call to pause, including failed ones and calls when already paused. */
  pauseAttempts = 0;
  async alert(e: RiskEventRecord, opts: { page: boolean }) {
    this.calls.push({
      kind: opts.page ? "page" : "alert",
      detail: `${e.severity} ${e.rule} ${e.subject}`,
    });
  }
  async widenBuffers(reason: string) {
    if (!this.widened) this.calls.push({ kind: "widen", detail: reason });
    this.widened = true;
  }
  async restoreBuffers() {
    if (this.widened) this.calls.push({ kind: "restore", detail: "" });
    this.widened = false;
  }
  async pause(reason: string) {
    this.pauseAttempts += 1;
    if (this.pauseFails) throw new Error("pause transaction failed");
    if (!this.paused) this.calls.push({ kind: "pause", detail: reason });
    this.paused = true;
  }
  async resolved(e: RiskEventRecord) {
    this.calls.push({ kind: "resolved", detail: `${e.severity} ${e.rule} ${e.subject}` });
  }
  kinds() {
    return this.calls.map((c) => c.kind);
  }
}

/** HedgeVault in memory: caps as one room figure, and every draw and repayment kept. */
export class FakeHedgeVault implements HedgeVaultPort {
  readonly draws: Array<{ to: Address; amount: bigint }> = [];
  readonly repays: bigint[] = [];
  constructor(
    public room: bigint,
    public out = 0n,
  ) {}
  async drawableNow() {
    return this.room;
  }
  async outstanding() {
    return this.out;
  }
  async draw(to: Address, amount: bigint): Promise<Hex> {
    if (amount > this.room) throw new Error("OutstandingCapExceeded");
    this.room -= amount;
    this.out += amount;
    this.draws.push({ to, amount });
    return "0x01";
  }
  async repay(amount: bigint): Promise<Hex> {
    this.out -= amount < this.out ? amount : this.out;
    this.repays.push(amount);
    return "0x02";
  }
}

/** The contracts' limits and parameters, matching `config` until a test changes them. */
export class FakeChainParams implements ChainParamsReader {
  readonly params: ChainParams;
  fail = false;
  constructor(config: Pick<CertaConfig, "risk" | "pricing">) {
    const r = config.risk;
    const staleness = config.pricing.onchainMaxFeedStalenessSeconds;
    this.params = {
      limits: {
        maxPerLock: BigInt(r.maxPerLockUsdcMinor),
        maxPerCustomer: BigInt(r.maxPerCustomerUsdcMinor),
        maxNetPerPair: BigInt(r.maxNetPerPairUsdcMinor),
        maxUtilisationBps: r.maxPoolUtilisationBps,
      },
      withdrawalNoticeSeconds: BigInt(r.poolWithdrawNoticeDays) * 86_400n,
      reserveBps: r.poolReserveBps,
      oracles: [{ pair: PAIR, primaryMaxStaleness: staleness, secondaryMaxStaleness: staleness }],
    };
  }
  async read(): Promise<ChainParams> {
    if (this.fail) throw new Error("rpc down");
    return structuredClone(this.params);
  }
}

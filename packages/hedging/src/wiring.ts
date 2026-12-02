/**
 * Builds the engine for a service from config: venues, stores, chain access, the hedger,
 * margin manager, risk monitor and reconciler. The hedger and risk services both use it.
 *
 * Mock venues live in process memory, so while venues are mocks the hedger service also runs
 * the risk loop (see services/hedger); the risk service runs on its own once venues are real.
 */
import {
  MockVenue,
  createAdapters,
  type Clock,
  type FxVenue,
  type PriceFeed,
} from "@certa/adapters";
import type { CertaConfig } from "@certa/config";
import type { PrismaClient } from "@certa/db";
import { PAIRS, type Pair } from "@certa/types";
import { defineChain, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { Alerter } from "./alerts.js";
import { PrismaBufferControl } from "./buffers.js";
import { ChainPauser, OnchainState, chainAddresses, publicClient } from "./chain.js";
import { Hedger } from "./hedger.js";
import { Ledger } from "./ledger.js";
import { HedgeLoop, RiskLoop, ServiceRiskActions, type LoopLog, type PairLock } from "./loops.js";
import { MarginManager, MemoryMarginSource, type MarginSource } from "./margin.js";
import { PnlTracker } from "./pnl.js";
import {
  PrismaHedgeStore,
  PrismaLedgerStore,
  PrismaLockSource,
  PrismaReconciliationStore,
  PrismaRiskEventStore,
} from "./prisma.js";
import { Reconciler } from "./reconcile.js";
import { RiskMonitor, riskOptions } from "./risk-monitor.js";
import type { PoolReader } from "./snapshot.js";

/** Anvil's well-known account 0: a public test key, holds RISK on local deploys only. */
const ANVIL_KEY_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export interface EngineEnv {
  RISK_PRIVATE_KEY?: string;
  HEDGE_WALLET_MOCK_BALANCE_USDC?: string;
  ALERT_EMAIL_TO?: string;
  SLACK_WEBHOOK_URL?: string;
  SLACK_ONCALL_GROUP?: string;
}

const isMock = (v: object) => Symbol.for("certa.adapter.mock") in v;

export function wireEngine(
  config: CertaConfig,
  db: PrismaClient,
  clock: Clock,
  env: EngineEnv = process.env,
) {
  const adapters = createAdapters(config, { clock });
  const feeds: PriceFeed[] = adapters.priceFeeds;
  const venues: FxVenue[] = [adapters.fxVenue];
  const mockVenues = isMock(adapters.fxVenue);
  if (mockVenues) {
    // D1: two mock venues, so routing and failover are exercised.
    venues.push(
      new MockVenue(adapters.scenario, feeds[0]!, {
        name: "mock-venue-b",
        feeBps: 3n,
        fundingBps: -100,
        midOffsetBps: 1n,
      }),
    );
  }
  const pairs: Pair[] = [...PAIRS];
  const h = config.hedging;
  const locks = new PrismaLockSource(db, config.chain.id);
  const hedgeStore = new PrismaHedgeStore(db);
  const hedger = new Hedger({
    venues,
    locks,
    store: hedgeStore,
    clock,
    options: {
      thresholdMinor: BigInt(h.rebalanceThresholdUsdcMinor),
      maxChildMinor: BigInt(h.maxChildOrderUsdcMinor),
      slippageCapBps: h.slippageCapBps,
    },
  });

  let wallet: MarginSource;
  if (mockVenues) {
    const whole = BigInt(env.HEDGE_WALLET_MOCK_BALANCE_USDC ?? "5000000");
    wallet = new MemoryMarginSource(whole * 1_000_000n);
  } else {
    // A real venue needs its own deposit path (D2: TREASURY-funded wallet on testnet); it is
    // built with the first real venue adapter.
    throw new Error(
      "Real venues need a margin source; none is built yet (Phase 3 runs on mock venues).",
    );
  }
  const margin = new MarginManager({
    venues,
    source: wallet,
    store: hedgeStore,
    clock,
    pairs,
    options: {
      floorBps: h.marginFloorBps,
      targetBps: h.marginTargetBps,
      ceilingBps: h.marginCeilingBps,
      minMarginMinor: BigInt(h.minVenueMarginUsdcMinor),
    },
  });

  const hasChain = Boolean(
    config.contracts.LockManager && config.contracts.RiskManager && config.contracts.CertaPool,
  );
  const client = publicClient(config.chain.rpcUrl);
  const onchain = hasChain
    ? new OnchainState(client, chainAddresses(config.contracts), config.chain.id)
    : null;

  function hedgeLoop(lock: PairLock, log: LoopLog) {
    return new HedgeLoop({
      hedger,
      margin,
      pairs,
      lock,
      clock,
      log,
      sweepMs: h.sweepIntervalMs,
      snapshotMs: h.snapshotIntervalMs,
    });
  }

  function riskLoop(log: LoopLog, failedTopUps: () => Promise<string[]>) {
    const events = new PrismaRiskEventStore(db);
    const buffers = new PrismaBufferControl(
      db,
      { model: config.pricing.model, feeTiers: config.fees.tiers },
      config.riskMonitor.bufferMultiplier,
    );
    const alerter = new Alerter({
      email: adapters.email,
      emailTo: (env.ALERT_EMAIL_TO ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      ...(env.SLACK_WEBHOOK_URL ? { slackWebhookUrl: env.SLACK_WEBHOOK_URL } : {}),
      ...(env.SLACK_ONCALL_GROUP ? { slackOncallGroup: env.SLACK_ONCALL_GROUP } : {}),
      environment: config.env,
      log: (msg, err) => log.error({ err }, msg),
    });
    const key = (env.RISK_PRIVATE_KEY ?? (config.env === "local" ? ANVIL_KEY_0 : undefined)) as
      Hex | undefined;
    const pauser =
      onchain && key
        ? new ChainPauser(
            client,
            privateKeyToAccount(key),
            defineChain({
              id: config.chain.id,
              name: config.chain.name,
              nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
              rpcUrls: { default: { http: [config.chain.rpcUrl] } },
            }),
            config.chain.rpcUrl,
            chainAddresses(config.contracts).RiskManager,
            BigInt(config.chain.minMaxFeePerGasWei),
          )
        : null;
    const actions = new ServiceRiskActions({
      alerter,
      buffers,
      log,
      pause: async () => {
        if (!pauser) throw new Error("Cannot pause: no RiskManager or RISK key configured");
        return pauser.pause();
      },
    });
    const monitor = new RiskMonitor({ events, actions, options: riskOptions(config.riskMonitor) });
    const pool: PoolReader = onchain ?? {
      utilisationBps: () => Promise.reject(new Error("no pool")),
      totalAssets: () => Promise.reject(new Error("no pool")),
    };
    const loop = new RiskLoop({
      snapshot: {
        clock,
        pairs,
        hedger,
        margin,
        venues,
        feeds,
        feedLimits: {
          maxStalenessSeconds: config.pricing.maxFeedStalenessSeconds,
          maxDeviationBps: config.pricing.maxFeedDeviationBps,
          maxClockSkewSeconds: 5,
        },
        pool,
        locks,
        pnl: new PnlTracker(venues),
      },
      monitor,
      ledger: new Ledger(new PrismaLedgerStore(db)),
      locks,
      failedTopUps,
      log,
      intervalMs: config.riskMonitor.intervalMs,
    });
    const reconciler = onchain
      ? new Reconciler({
          chain: onchain,
          mirror: locks,
          venues,
          hedges: hedgeStore,
          events,
          runs: new PrismaReconciliationStore(db),
          actions,
          clock,
          pairs,
        })
      : null;
    return { loop, monitor, reconciler, buffers, actions };
  }

  /** Failed top-ups recorded since the last call (for a risk loop in another process). */
  function failedTopUpsFromDb() {
    let since = clock.now();
    return async () => {
      const now = clock.now();
      const rows = await db.marginTransfer.findMany({
        where: { status: "failed", direction: "to_venue", createdAt: { gt: since, lte: now } },
        select: { venue: true },
      });
      since = now;
      return [...new Set(rows.map((r) => r.venue))];
    };
  }

  return {
    adapters,
    venues,
    feeds,
    pairs,
    mockVenues,
    locks,
    hedgeStore,
    hedger,
    margin,
    wallet,
    onchain,
    hedgeLoop,
    riskLoop,
    failedTopUpsFromDb,
  };
}

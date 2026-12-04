/**
 * Builds the engine for a service from config: venues, stores, chain access, the hedger,
 * margin manager, risk monitor and reconciler. The hedger and risk services both use it.
 *
 * Mock venues live in process memory, so while venues are mocks the hedger service also runs
 * the risk loop (see services/hedger); the risk service runs on its own once venues are real.
 */
import {
  MockVenue,
  SimPriceFeed,
  adapterKind,
  createAdapters,
  simOptionsFromEnv,
  type Clock,
  type FxVenue,
  type MarketState,
  type PriceFeed,
} from "@certa/adapters";
import type { CertaConfig } from "@certa/config";
import type { PrismaClient } from "@certa/db";
import { PAIRS, type Pair } from "@certa/types";
import { defineChain, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { alerterFromEnv } from "./alerts.js";
import { PrismaBufferControl } from "./buffers.js";
import {
  ChainPauser,
  OnchainHedgeVault,
  OnchainParams,
  OnchainState,
  chainAddresses,
  publicClient,
  type TxSigner,
} from "./chain.js";
import { ConfigChainCheck } from "./config-check.js";
import { Hedger } from "./hedger.js";
import { Indexer } from "./indexer.js";
import { Ledger } from "./ledger.js";
import { HedgeLoop, RiskLoop, ServiceRiskActions, type LoopLog, type PairLock } from "./loops.js";
import {
  MarginManager,
  MemoryMarginSource,
  VaultMarginSource,
  type MarginSource,
} from "./margin.js";
import { PnlTracker } from "./pnl.js";
import {
  PrismaHedgeStore,
  PrismaLedgerStore,
  PrismaLockSource,
  PrismaPnlDayStore,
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
  /** "mock" (default): an in-memory hedge wallet. "vault": draw margin from the pool. */
  HEDGE_MARGIN_SOURCE?: string;
  /** HEDGER role on HedgeVault (vault source). Anvil key 0 on local. */
  HEDGER_PRIVATE_KEY?: string;
  /** The hedge wallet: receives venue withdrawals and repays the pool (vault source). */
  HEDGE_WALLET_PRIVATE_KEY?: string;
  HEDGE_WALLET_MOCK_BALANCE_USDC?: string;
  ALERT_EMAIL_TO?: string;
  SLACK_WEBHOOK_URL?: string;
  SLACK_ONCALL_GROUP?: string;
}

const isMock = (v: object) => Symbol.for("certa.adapter.mock") in v;

export interface EngineOptions {
  /**
   * Where the simulated market's overlay and live price are shared (Redis in the hedger), so
   * the hedger fills at the price the API quotes and the keeper pushes. Sim adapters only.
   */
  market?: MarketState;
}

export function wireEngine(
  config: CertaConfig,
  db: PrismaClient,
  clock: Clock,
  env: EngineEnv & Record<string, string | undefined> = process.env,
  opts: EngineOptions = {},
) {
  const sim = config.adapters.fxVenue === "sim";
  const adapters = createAdapters(config, {
    clock,
    ...(sim
      ? {
          sim: {
            ...simOptionsFromEnv(env, config.pricing.model),
            ...(opts.market ? { state: opts.market } : {}),
          },
        }
      : {}),
  });
  const feeds: PriceFeed[] = adapters.priceFeeds;
  const venues: FxVenue[] = [adapters.fxVenue];
  // Mock and sim venues both keep their book in this process's memory.
  const mockVenues = isMock(adapters.fxVenue);
  const simVenue = adapterKind(adapters.fxVenue) === "sim";
  if (mockVenues && !simVenue) {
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

  const client = publicClient(config.chain.rpcUrl);
  const chain = defineChain({
    id: config.chain.id,
    name: config.chain.name,
    nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
    rpcUrls: { default: { http: [config.chain.rpcUrl] } },
  });
  const signer = (key: Hex): TxSigner => ({
    client,
    account: privateKeyToAccount(key),
    chain,
    rpcUrl: config.chain.rpcUrl,
    minMaxFeePerGas: BigInt(config.chain.minMaxFeePerGasWei),
  });
  // An empty value (`KEY=` in .env) counts as unset.
  const localKey = (k: string | undefined) =>
    (k || (config.env === "local" ? ANVIL_KEY_0 : undefined)) as Hex | undefined;

  const sourceKind = env.HEDGE_MARGIN_SOURCE || "mock";
  let wallet: MarginSource;
  let vault: OnchainHedgeVault | null = null;
  if (sourceKind === "vault") {
    const hedgerKey = localKey(env.HEDGER_PRIVATE_KEY);
    const walletKey = localKey(env.HEDGE_WALLET_PRIVATE_KEY);
    if (!config.contracts.HedgeVault || !hedgerKey || !walletKey) {
      throw new Error(
        "HEDGE_MARGIN_SOURCE=vault needs HedgeVault in the deployment, HEDGER_PRIVATE_KEY " +
          "(HEDGER role on HedgeVault) and HEDGE_WALLET_PRIVATE_KEY.",
      );
    }
    if (!mockVenues) {
      // Each real venue has its own deposit address; they arrive with the first real adapter.
      throw new Error("Real venues need deposit addresses for the vault; none are configured yet.");
    }
    const hedgeWallet = signer(walletKey);
    vault = new OnchainHedgeVault(
      config.contracts.HedgeVault as Address,
      config.tokens.USDC.address as Address,
      signer(hedgerKey),
      hedgeWallet,
    );
    // Mock venues hold margin in memory, so the hedge wallet stands in as every venue's
    // deposit address (ADMIN allowlists it with HedgeVault.setVenue): drawn USDC really
    // leaves the pool and really comes back.
    const deposits = Object.fromEntries(
      venues.map((v) => [v.name, hedgeWallet.account.address]),
    ) as Record<string, Address>;
    wallet = new VaultMarginSource(vault, deposits);
  } else if (sourceKind !== "mock") {
    throw new Error(`HEDGE_MARGIN_SOURCE must be "mock" or "vault", not "${sourceKind}"`);
  } else if (mockVenues) {
    const whole = BigInt(env.HEDGE_WALLET_MOCK_BALANCE_USDC || "5000000");
    wallet = new MemoryMarginSource(whole * 1_000_000n);
  } else {
    throw new Error("Real venues draw margin through the vault: set HEDGE_MARGIN_SOURCE=vault.");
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

  function alerter(log: LoopLog) {
    return alerterFromEnv(env, {
      email: adapters.email,
      environment: config.env,
      log: (msg, err) => log.error({ err }, msg),
    });
  }

  function riskLoop(log: LoopLog, failedTopUps: () => Promise<string[]>) {
    const events = new PrismaRiskEventStore(db);
    const buffers = new PrismaBufferControl(
      db,
      { model: config.pricing.model, feeTiers: config.fees.tiers },
      config.riskMonitor.bufferMultiplier,
    );
    const alerts = alerter(log);
    const key = localKey(env.RISK_PRIVATE_KEY);
    // Fail at start, not at the first hard breach: a risk loop that cannot pause only pages.
    if (onchain && !key) {
      throw new Error(
        `RISK_PRIVATE_KEY is required in ${config.env}: the risk monitor must be able to pause ` +
          "new locks (the key needs the RISK role on RiskManager).",
      );
    }
    const pauser =
      onchain && key
        ? new ChainPauser(
            client,
            privateKeyToAccount(key),
            chain,
            config.chain.rpcUrl,
            chainAddresses(config.contracts).RiskManager,
            BigInt(config.chain.minMaxFeePerGasWei),
          )
        : null;
    const actions = new ServiceRiskActions({
      alerter: alerts,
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
    /**
     * The last block the lock mirror is complete up to: the LockManager indexer's cursor, or,
     * where window locks are deployed, the lower of it and WindowLockManager's (both streams
     * write the mirror).
     */
    const mirrorBlock = async (): Promise<bigint | null> => {
      const a = chainAddresses(config.contracts);
      const ids = [Indexer.cursorOf(config.chain.id, "LockManager", a.LockManager)];
      if (a.WindowLockManager) {
        ids.push(Indexer.cursorOf(config.chain.id, "WindowLockManager", a.WindowLockManager));
      }
      const rows = await db.indexerCursor.findMany({ where: { id: { in: ids } } });
      if (rows.length < ids.length) return null;
      return rows.reduce((m, r) => (r.blockNumber < m ? r.blockNumber : m), rows[0]!.blockNumber);
    };
    const loop = new RiskLoop({
      snapshot: {
        clock,
        pairs,
        hedger,
        margin,
        venues,
        // A stale drill on the simulated market pauses quotes (STALE_PRICE), but the risk monitor
        // watches the live price: a hard feed breach would pause new locks on-chain, which on
        // the shared sandbox only the owner's ADMIN key can lift (decision 2026-12-04).
        feeds: adapters.market
          ? feeds.map((f) => new SimPriceFeed(f.source, adapters.market!, { ignoreStale: true }))
          : feeds,
        feedLimits: {
          maxStalenessSeconds: config.pricing.maxFeedStalenessSeconds,
          maxDeviationBps: config.pricing.maxFeedDeviationBps,
          maxClockSkewSeconds: 5,
        },
        pool,
        locks,
        ...(onchain
          ? {
              indexerLag: async () => {
                const cursor = await mirrorBlock();
                if (cursor === null) return null;
                const head = await client.getBlockNumber();
                return head > cursor ? head - cursor : 0n;
              },
            }
          : {}),
        // The day's start is stored, so a restart keeps the daily-loss figure. Mock venues
        // lose their totals on a restart; their figures continue from the last checkpoint.
        pnl: new PnlTracker(venues, {
          store: new PrismaPnlDayStore(db, config.chain.id),
          venuesDurable: !mockVenues,
        }),
        ...(vault && wallet instanceof VaultMarginSource
          ? { hedgeVault: { vault, venues: wallet.venues } }
          : {}),
      },
      monitor,
      ledger: new Ledger(new PrismaLedgerStore(db)),
      locks,
      failedTopUps,
      log,
      intervalMs: config.riskMonitor.intervalMs,
    });
    const reconciliationRuns = new PrismaReconciliationStore(db);
    const reconciler = onchain
      ? new Reconciler({
          chain: onchain,
          mirror: locks,
          // Mock venues keep positions in process memory, so after a restart they would not
          // match the recorded fills and every run would pause. Their check is skipped; the
          // chain, mirror, exposure and pool reserves are still compared.
          venues: mockVenues ? [] : venues,
          hedges: hedgeStore,
          events,
          runs: reconciliationRuns,
          actions,
          clock,
          pairs,
          mirrorBlock,
        })
      : null;
    return {
      loop,
      monitor,
      reconciler,
      buffers,
      actions,
      /** When the newest reconciliation run started, for the daily scheduler's catch-up. */
      lastReconciliationAt: () => reconciliationRuns.lastStartedAt(),
    };
  }

  /**
   * The config-vs-chain check (risk worker): null without deployed contracts. Needs no venue
   * and no key, so it runs while venues are mocks too.
   */
  function configCheck(log: LoopLog): ConfigChainCheck | null {
    if (!onchain) return null;
    const oracle = config.contracts.OracleAdapter as Address | undefined;
    return new ConfigChainCheck({
      reader: new OnchainParams(
        client,
        { ...chainAddresses(config.contracts), ...(oracle ? { OracleAdapter: oracle } : {}) },
        pairs,
      ),
      config,
      events: new PrismaRiskEventStore(db),
      alerts: alerter(log),
      clock,
      log,
    });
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
    vault,
    onchain,
    hedgeLoop,
    riskLoop,
    configCheck,
    failedTopUpsFromDb,
  };
}

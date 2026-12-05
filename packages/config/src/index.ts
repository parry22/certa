/**
 * Per-environment configuration for WeaveOS.
 *
 * One code path for every environment; only these values differ. Secrets are never
 * stored here — they come from environment variables at runtime.
 * Arc values verified against docs.arc.io on 2026-12-01 (see docs/decisions.md).
 */
import { z } from "zod";
import deploymentsJson from "./deployments.json" with { type: "json" };

export const ENVIRONMENTS = ["local", "sandbox", "staging", "production"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export const ADAPTERS = [
  "priceFeed",
  "fxVenue",
  "kyb",
  "walletScreening",
  "email",
  "yieldSource",
] as const;
export type AdapterName = (typeof ADAPTERS)[number];
/**
 * "sim" (price feed and FX venue only, always together): a simulated hedging market that
 * follows the live EUR/USD price, for the sandbox hedge demo (decision 2026-12-04, "Hedge demo:
 * simulated market"). Allowed only where mock prices are (`mockPricesAllowed`).
 */
export type AdapterMode = "mock" | "real" | "sim";
export const SIM_ADAPTERS: readonly AdapterName[] = ["priceFeed", "fxVenue"];

/**
 * Which set of contracts to use on the chain: the main deployment, or the developer
 * sandbox's own (SandboxLockManager with time travel; Phase 5, decision X7). Set by
 * CERTA_DEPLOYMENT; never "sandbox" in production.
 */
export const DEPLOYMENTS = ["main", "sandbox"] as const;
export type Deployment = (typeof DEPLOYMENTS)[number];

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "Expected a 0x-prefixed 20-byte address");
const minor = z.string().regex(/^\d+$/, "Expected an integer amount in minor units");

const tokenSchema = z.object({ address, decimals: z.literal(6) });

export const decimalString = z.string().regex(/^\d+(\.\d{1,18})?$/, "a non-negative decimal");

const configSchema = z.object({
  env: z.enum(ENVIRONMENTS),
  deployment: z.enum(DEPLOYMENTS),
  productName: z.string().min(1),
  chain: z.object({
    id: z.number().int().positive(),
    name: z.string(),
    rpcUrl: z.url(),
    /** Other RPCs for reads, tried in order when rpcUrl fails or rate-limits (CERTA_RPC_FALLBACK_URLS). */
    rpcFallbackUrls: z.array(z.url()).optional(),
    wsUrl: z.url().optional(),
    explorerUrl: z.url().optional(),
    /** Arc's mempool silently drops txs with maxFeePerGas below 20 gwei. */
    minMaxFeePerGasWei: z.string().regex(/^\d+$/),
  }),
  tokens: z.object({ USDC: tokenSchema, EURC: tokenSchema }),
  contracts: z.record(z.string(), address),
  fees: z.object({
    /** WeaveOS fee in basis points (30 = 0.30%). */
    defaultBps: z.number().int().min(0).max(100), // LockManager maxFeeBps
    /** Fee per customer tier, basis points; on-chain cap is 1% (100 bps). */
    tiers: z.record(z.string(), z.number().int().min(0).max(100)),
  }),
  risk: z.object({
    maxPerLockUsdcMinor: minor,
    maxPerCustomerUsdcMinor: minor,
    maxNetPerPairUsdcMinor: minor,
    maxPoolUtilisationBps: z.number().int().min(0).max(10_000),
    poolWithdrawNoticeDays: z.number().int().min(0),
    /** Pool capital reserved per lock, bps of the USDC notional (LockManager reserveBps). */
    poolReserveBps: z.number().int().min(1).max(10_000),
  }),
  pricing: z.object({
    quoteTtlSeconds: z.number().int().positive(),
    /** Pricing engine's limit: no quote from a feed older than this. */
    maxFeedStalenessSeconds: z.number().int().positive(),
    maxFeedDeviationBps: z.number().int().positive(),
    /**
     * On-chain backstop in OracleAdapter (deploy script `ONCHAIN_MAX_STALENESS`). Looser than
     * the quoting limit because real feeds (e.g. Chainlink EUR/USD) update far less often.
     */
    onchainMaxFeedStalenessSeconds: z.number().int().positive(),
    /** Formula inputs (approved 2026-12-02). Decimal strings are annual fractions. */
    model: z.object({
      rateBase: decimalString, // USD reference rate (SOFR)
      rateQuote: decimalString, // EUR reference rate (€STR)
      venueFeeBps: decimalString,
      slippageAtDepthBps: decimalString,
      fundingBpsPerYear: decimalString,
      bufferK: decimalString,
      volatility: decimalString, // annualised, until a live source exists
      depositBps: z.number().int().min(500).max(1000),
    }),
    minTenorSeconds: z.number().int().positive(),
    maxTenorSeconds: z.number().int().positive(),
    /** Quote requests per API key per minute. */
    quotesPerMinutePerKey: z.number().int().positive(),
  }),
  /** Hedger and margin manager (Phase 3; thresholds approved 2026-12-02, D3). */
  hedging: z.object({
    /** Trade when |target − hedge| on a pair is above this. */
    rebalanceThresholdUsdcMinor: minor,
    /** Largest single child order. */
    maxChildOrderUsdcMinor: minor,
    /** Limit price distance from the venue's mid, bps. */
    slippageCapBps: z.number().int().positive().max(500),
    /** Sweep every pair this often even without a lock event. */
    sweepIntervalMs: z.number().int().positive(),
    /** Venue margin as bps of hedge size: top up under floor, sweep over ceiling, to target. */
    marginFloorBps: z.number().int().positive(),
    marginTargetBps: z.number().int().positive(),
    marginCeilingBps: z.number().int().positive(),
    /** Working margin each venue keeps even when flat, so the next hedge can be placed. */
    minVenueMarginUsdcMinor: minor,
    /** Venue position snapshots for the ledger and reconciliation. */
    snapshotIntervalMs: z.number().int().positive(),
  }),
  /** Risk monitor rules (Phase 3). Hard values are the brief's; soft ones are early warnings. */
  riskMonitor: z.object({
    intervalMs: z.number().int().positive(),
    unhedgedSoftUsdcMinor: minor,
    unhedgedSoftForMs: z.number().int().min(0),
    unhedgedHardUsdcMinor: minor,
    unhedgedHardForMs: z.number().int().min(0),
    marginSoftBps: z.number().int().positive(),
    marginHardBps: z.number().int().positive(),
    venueDownSoftForMs: z.number().int().min(0),
    venueDownHardForMs: z.number().int().min(0),
    poolUtilisationSoftBps: z.number().int().min(0).max(10_000),
    dailyLossSoftBps: z.number().int().positive(),
    dailyLossHardBps: z.number().int().positive(),
    marketMoveSoftBps: z.number().int().positive(),
    marketMoveWindowMs: z.number().int().positive(),
    /** Soft breach: multiply k by this (D4) until the cool-down passes with none open. */
    bufferMultiplier: decimalString,
    bufferCoolDownMs: z.number().int().min(0),
    /** Soft alert: pool hedge money out exceeds the funded venues' equity by more than this. */
    unbookedLossSoftUsdcMinor: minor,
    unbookedLossForMs: z.number().int().min(0),
  }),
  adapters: z.record(z.enum(ADAPTERS), z.enum(["mock", "real", "sim"])),
  databaseUrl: z.string().min(1),
  redisUrl: z.string().min(1),
});

export type CertaConfig = z.infer<typeof configSchema>;

const GWEI = 1_000_000_000n;

const ARC_TESTNET = {
  id: 5042002,
  name: "Arc Testnet",
  rpcUrl: "https://rpc.testnet.arc.io",
  wsUrl: "wss://rpc.testnet.arc.io",
  explorerUrl: "https://explorer.testnet.arc.io",
  minMaxFeePerGasWei: (20n * GWEI).toString(),
};

const ARC_MAINNET = {
  id: 5042,
  name: "Arc",
  rpcUrl: "https://rpc.mainnet.arc.io",
  explorerUrl: "https://explorer.arc.io",
  minMaxFeePerGasWei: (20n * GWEI).toString(),
};

/** Local Arc fork (arc-anvil --fork-url <testnet>): testnet token addresses, own chain id. */
const LOCAL_CHAIN = {
  id: 31337,
  name: "Arc Local Fork",
  rpcUrl: "http://127.0.0.1:8545",
  minMaxFeePerGasWei: (20n * GWEI).toString(),
};

const USDC_ADDRESS = "0x3600000000000000000000000000000000000000";
const TESTNET_TOKENS = {
  USDC: { address: USDC_ADDRESS, decimals: 6 as const },
  EURC: { address: "0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a", decimals: 6 as const },
};

const USDC_6 = 1_000_000n;
const DEFAULTS = {
  productName: "WeaveOS",
  fees: { defaultBps: 30, tiers: { standard: 30 } },
  risk: {
    maxPerLockUsdcMinor: (100_000n * USDC_6).toString(), // raised from $50K on 2026-12-03 (owner decision)
    maxPerCustomerUsdcMinor: (250_000n * USDC_6).toString(),
    maxNetPerPairUsdcMinor: (1_000_000n * USDC_6).toString(),
    maxPoolUtilisationBps: 6000,
    poolWithdrawNoticeDays: 7,
    poolReserveBps: 1000,
  },
  pricing: {
    quoteTtlSeconds: 30,
    maxFeedStalenessSeconds: 60,
    maxFeedDeviationBps: 15,
    onchainMaxFeedStalenessSeconds: 3600,
    model: {
      rateBase: "0.0403", // SOFR, NY Fed, 30 Nov 2026
      rateQuote: "0.02445", // €STR, ECB, 30 Nov 2026
      venueFeeBps: "2",
      slippageAtDepthBps: "10",
      fundingBpsPerYear: "0",
      bufferK: "0.1", // lowered from 0.5 on 2026-12-02 (backtest: buffer was nearly pure margin)
      volatility: "0.0553", // realised EUR/USD, ECB daily, Dec 2025–Nov 2026
      depositBps: 500,
    },
    minTenorSeconds: 3600, // intraday and weekend locks (decision 2026-12-02)
    maxTenorSeconds: 365 * 24 * 3600,
    quotesPerMinutePerKey: 30,
  },
  hedging: {
    rebalanceThresholdUsdcMinor: (5_000n * USDC_6).toString(), // $5K (brief)
    maxChildOrderUsdcMinor: (250_000n * USDC_6).toString(),
    slippageCapBps: 15,
    sweepIntervalMs: 10_000,
    marginFloorBps: 2_500, // 25% (brief)
    marginTargetBps: 3_250,
    marginCeilingBps: 4_000, // 40% (brief)
    minVenueMarginUsdcMinor: (100_000n * USDC_6).toString(), // covers $1M of hedge at 10% initial margin
    snapshotIntervalMs: 60_000,
  },
  riskMonitor: {
    intervalMs: 10_000, // brief: every 10 seconds
    unhedgedSoftUsdcMinor: (10_000n * USDC_6).toString(),
    unhedgedSoftForMs: 30_000,
    unhedgedHardUsdcMinor: (25_000n * USDC_6).toString(), // brief: $25K for 2 minutes
    unhedgedHardForMs: 120_000,
    marginSoftBps: 2_000,
    marginHardBps: 1_500, // brief: under 15%
    venueDownSoftForMs: 10_000,
    venueDownHardForMs: 60_000, // brief: 60 seconds
    poolUtilisationSoftBps: 5_000,
    dailyLossSoftBps: 50,
    dailyLossHardBps: 100, // brief: 1% of the pool
    marketMoveSoftBps: 200,
    marketMoveWindowMs: 300_000,
    bufferMultiplier: "2", // D4: k × 2
    bufferCoolDownMs: 900_000, // D4: 15 minutes
    // Unrealised swings settle within the hour; a shortfall that lasts is a loss to book.
    unbookedLossSoftUsdcMinor: (1_000n * USDC_6).toString(),
    unbookedLossForMs: 3_600_000,
  },
  adapters: Object.fromEntries(ADAPTERS.map((a) => [a, "mock"])) as Record<
    AdapterName,
    AdapterMode
  >,
};

type Profile = Omit<
  CertaConfig,
  "env" | "deployment" | "contracts" | "databaseUrl" | "redisUrl" | "tokens"
> & {
  tokens: { USDC: CertaConfig["tokens"]["USDC"]; EURC: CertaConfig["tokens"]["EURC"] | null };
};

const PROFILES: Record<Environment, Profile> = {
  local: { ...DEFAULTS, chain: LOCAL_CHAIN, tokens: TESTNET_TOKENS },
  sandbox: { ...DEFAULTS, chain: ARC_TESTNET, tokens: TESTNET_TOKENS },
  staging: { ...DEFAULTS, chain: ARC_TESTNET, tokens: TESTNET_TOKENS },
  production: {
    ...DEFAULTS,
    chain: ARC_MAINNET,
    // EURC mainnet: docs.arc.io contract-addresses, checked on-chain 2026-12-01 (symbol EURC, 6 decimals).
    tokens: {
      USDC: { address: USDC_ADDRESS, decimals: 6 },
      EURC: { address: "0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1", decimals: 6 },
    },
  },
};

const deployments = deploymentsJson as Record<string, Record<string, string>>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

type Env = Record<string, string | undefined>;

/** Node built-ins, loaded lazily so importing this module stays browser-safe. */
function nodeBuiltin<T>(id: string): T | undefined {
  const get = globalThis.process?.getBuiltinModule;
  return typeof get === "function" ? (get(id) as T) : undefined;
}

/**
 * Where `pnpm contracts:deploy:local` writes the local chain's addresses
 * (contracts/deployments/31337.json). Gitignored and never synced into deployments.json,
 * because a fork's addresses change with its state. Resolved from this module (src/ or
 * dist/ of packages/config) to the repo root; undefined without a filesystem.
 */
export function localDeploymentsFile(deployment: Deployment = "main"): string | undefined {
  const path = nodeBuiltin<typeof import("node:path")>("node:path");
  if (!path || !import.meta.dirname) return undefined;
  return path.resolve(
    import.meta.dirname,
    "../../..",
    `contracts/deployments/${deploymentKey(31337, deployment)}.json`,
  );
}

/** The key of a deployment in deployments.json: `5042002`, or `5042002-sandbox`. */
export function deploymentKey(chainId: number, deployment: Deployment): string {
  return deployment === "sandbox" ? `${chainId}-sandbox` : String(chainId);
}

export interface LoadConfigOptions {
  /** Override the local deployments file (tests). `null` disables reading it. */
  localDeploymentsFile?: string | null;
}

/**
 * Read the local chain's deployed addresses at load time, or {} when the file does not
 * exist (contracts not deployed yet) or when there is no filesystem (browser bundles).
 */
function readLocalDeployments(file: string | undefined | null): Record<string, string> {
  if (!file) return {};
  const fs = nodeBuiltin<typeof import("node:fs")>("node:fs");
  if (!fs || !fs.existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("expected an object of contract name to address");
    }
    return parsed as Record<string, string>;
  } catch (err) {
    throw new ConfigError(`Invalid local deployments file ${file}: ${String(err)}`);
  }
}

/**
 * Build and validate config for the environment named by CERTA_ENV (default "local").
 * Fails fast with every problem listed. Production also requires ALLOW_MAINNET=true.
 * The local profile picks up contract addresses from contracts/deployments/31337.json
 * when a local deploy has written it, and is valid with no contracts when it has not.
 */
export function loadConfig(env: Env = process.env, opts: LoadConfigOptions = {}): CertaConfig {
  const name = (env.CERTA_ENV ?? "local") as Environment;
  if (!ENVIRONMENTS.includes(name)) {
    throw new ConfigError(`CERTA_ENV must be one of ${ENVIRONMENTS.join(", ")}; got "${name}"`);
  }
  if (name === "production" && env.ALLOW_MAINNET !== "true") {
    throw new ConfigError(
      "Production (Arc mainnet) is locked. Set ALLOW_MAINNET=true only after legal sign-off.",
    );
  }
  const profile = PROFILES[name];
  const deployment = (env.CERTA_DEPLOYMENT ?? "main") as Deployment;
  if (!DEPLOYMENTS.includes(deployment)) {
    throw new ConfigError(
      `CERTA_DEPLOYMENT must be one of ${DEPLOYMENTS.join(", ")}; got "${deployment}"`,
    );
  }
  if (name === "production" && deployment !== "main") {
    throw new ConfigError("The sandbox deployment (time travel) is never used in production.");
  }
  const key = deploymentKey(profile.chain.id, deployment);

  const adapters = { ...profile.adapters };
  for (const a of ADAPTERS) {
    const key = `CERTA_ADAPTER_${a.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
    const v = env[key];
    if (v !== undefined) adapters[a] = v as AdapterMode;
  }

  const eurcAddress = env.CERTA_EURC_ADDRESS ?? profile.tokens.EURC?.address;
  const candidate = {
    ...profile,
    env: name,
    deployment,
    productName: env.CERTA_PRODUCT_NAME ?? profile.productName,
    chain: {
      ...profile.chain,
      rpcUrl: env.CERTA_RPC_URL ?? profile.chain.rpcUrl,
      ...(env.CERTA_RPC_FALLBACK_URLS
        ? {
            rpcFallbackUrls: env.CERTA_RPC_FALLBACK_URLS.split(",")
              .map((u) => u.trim())
              .filter(Boolean),
          }
        : {}),
    },
    tokens: {
      USDC: profile.tokens.USDC,
      EURC: eurcAddress ? { address: eurcAddress, decimals: 6 } : undefined,
    },
    contracts:
      name === "local"
        ? {
            ...deployments[key],
            ...readLocalDeployments(
              opts.localDeploymentsFile === undefined
                ? localDeploymentsFile(deployment)
                : opts.localDeploymentsFile,
            ),
          }
        : (deployments[key] ?? {}),
    adapters,
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
  };

  const parsed = configSchema.safeParse(candidate);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new ConfigError(`Invalid ${name} config:\n${problems.join("\n")}`);
  }
  checkSimAdapters(parsed.data);
  return withHedgeThreshold(parsed.data, env.HEDGE_MIN_NOTIONAL_MINOR);
}

/**
 * "sim" is a simulated market: only for the price feed and the FX venue, both together (so
 * quotes, marks, fills and the on-chain stand-in feeds all see one market), and only where mock
 * prices are allowed (local runs, the sandbox deployment on Arc testnet).
 */
function checkSimAdapters(c: CertaConfig): void {
  const sims = ADAPTERS.filter((a) => c.adapters[a] === "sim");
  if (sims.length === 0) return;
  const wrong = sims.filter((a) => !SIM_ADAPTERS.includes(a));
  if (wrong.length > 0) {
    throw new ConfigError(
      `"sim" is only for the price feed and the FX venue, not ${wrong.join(", ")}.`,
    );
  }
  if (c.adapters.priceFeed !== "sim" || c.adapters.fxVenue !== "sim") {
    throw new ConfigError(
      "The simulated market needs both CERTA_ADAPTER_PRICE_FEED=sim and CERTA_ADAPTER_FX_VENUE=sim, so quotes and hedge fills see one market.",
    );
  }
  if (!mockPricesAllowed(c)) {
    throw new ConfigError(
      `The simulated market is for the sandbox only (local runs, or CERTA_ENV=sandbox with CERTA_DEPLOYMENT=sandbox on Arc testnet), not ${c.env}/${c.deployment} on chain ${c.chain.id}.`,
    );
  }
}

/**
 * HEDGE_MIN_NOTIONAL_MINOR: the hedger's rebalance threshold in USDC minor units, so the sandbox
 * hedges its small locks (a 3 USDC lock is far under the brief's $5K). Unset or empty: the
 * profile's value. Refused in production, where the approved $5K stays (decision D3).
 */
function withHedgeThreshold(c: CertaConfig, raw: string | undefined): CertaConfig {
  const v = raw?.trim();
  if (!v) return c;
  if (c.env === "production") {
    throw new ConfigError(
      "HEDGE_MIN_NOTIONAL_MINOR cannot be set in production: the approved $5K threshold stays.",
    );
  }
  if (!/^\d{1,18}$/.test(v)) {
    throw new ConfigError(
      `HEDGE_MIN_NOTIONAL_MINOR must be a whole number of USDC minor units, not "${v}"`,
    );
  }
  return { ...c, hedging: { ...c.hedging, rebalanceThresholdUsdcMinor: BigInt(v).toString() } };
}

/** Values safe to ship to browsers (no URLs with credentials, no secrets). */
export function publicConfig(c: CertaConfig) {
  return {
    env: c.env,
    deployment: c.deployment,
    productName: c.productName,
    chain: { id: c.chain.id, name: c.chain.name, explorerUrl: c.chain.explorerUrl },
    tokens: c.tokens,
    contracts: c.contracts,
  };
}

/** The product name, for code that only needs branding (works in the browser too). */
/**
 * Whether quotes may be priced and signed on mock price feeds (decision 2026-12-03). Only
 * where no real money exists: local runs, and the sandbox deployment in the sandbox
 * environment on Arc testnet (test tokens). Never staging, production or mainnet.
 */
export function mockPricesAllowed(c: Pick<CertaConfig, "env" | "deployment" | "chain">): boolean {
  if (c.env === "local") return true;
  return (
    c.env === "sandbox" &&
    c.deployment === "sandbox" &&
    (c.chain.id === ARC_TESTNET_CHAIN_ID || c.chain.id === LOCAL_CHAIN_ID)
  );
}

const ARC_TESTNET_CHAIN_ID = 5042002;
const LOCAL_CHAIN_ID = 31337;

export const DEFAULT_PRODUCT_NAME = DEFAULTS.productName;

/** Product name from CERTA_PRODUCT_NAME, falling back to the default. No other config needed. */
export function productName(env: Env = process.env): string {
  return env.CERTA_PRODUCT_NAME || DEFAULT_PRODUCT_NAME;
}

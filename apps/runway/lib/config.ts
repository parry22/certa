/**
 * Product values from @certa/config (limits, chain, explorer). Server only. The database
 * and Redis URLs are placeholders: this app never connects to either.
 */
import { loadConfig, type CertaConfig } from "@certa/config";
import { configEnv } from "./hosting";
import type { AppLimits } from "./types";

let cached: CertaConfig | undefined;

export function appConfig(): CertaConfig {
  if (cached) return cached;
  const placeholders = {
    DATABASE_URL: "postgres://runway@localhost/unused",
    REDIS_URL: "redis://localhost/unused",
  };
  const env = process.env;
  try {
    cached = loadConfig(
      {
        CERTA_ENV: configEnv(env),
        CERTA_DEPLOYMENT: env.CERTA_DEPLOYMENT,
        CERTA_RPC_URL: env.CERTA_RPC_URL,
        CERTA_EURC_ADDRESS: env.CERTA_EURC_ADDRESS,
        ...placeholders,
      },
      { localDeploymentsFile: null },
    );
  } catch {
    // Runway Lock runs on the sandbox; anything it cannot load falls back to Arc testnet.
    cached = loadConfig({ CERTA_ENV: "sandbox", ...placeholders }, { localDeploymentsFile: null });
  }
  return cached;
}

export function appLimits(): AppLimits {
  const c = appConfig();
  return {
    maxPerLockUsdcMinor: c.risk.maxPerLockUsdcMinor,
    minTenorSeconds: c.pricing.minTenorSeconds,
    maxTenorSeconds: c.pricing.maxTenorSeconds,
    quoteTtlSeconds: c.pricing.quoteTtlSeconds,
  };
}

/** The block explorer for a chain id, when the configured chain has one. */
export function explorerFor(chainId: number): string | null {
  const c = appConfig();
  return chainId === c.chain.id ? (c.chain.explorerUrl ?? null) : null;
}

/** The configured chain's name as users see it ("Arc Testnet" shows as "Arc"). */
export function chainLabel(name: string = appConfig().chain.name): string {
  return name.replace(/\s*\btestnet\b/i, "").trim() || name;
}

/** Who the customer faces in every lock: the product's LockManager on the configured chain. */
export function counterpartyLabel(name: string): string {
  return `${name} LockManager · ${chainLabel()}`;
}

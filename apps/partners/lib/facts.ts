/**
 * Product limits from @certa/config, read on the server. The database and Redis URLs are
 * placeholders: the dashboard connects to neither, but the config requires them.
 */
import "server-only";
import { loadConfig, productName } from "@certa/config";

const PLACEHOLDERS = {
  DATABASE_URL: "postgres://partners@localhost/unused",
  REDIS_URL: "redis://localhost",
};

function load(env: string) {
  return loadConfig({ CERTA_ENV: env, ...PLACEHOLDERS }, { localDeploymentsFile: null });
}

const config = load(process.env.CERTA_ENV ?? "local");

export const FACTS = {
  name: productName(),
  minTenorSeconds: config.pricing.minTenorSeconds,
  maxTenorSeconds: config.pricing.maxTenorSeconds,
  maxPerLockMinor: config.risk.maxPerLockUsdcMinor,
  quoteTtlSeconds: config.pricing.quoteTtlSeconds,
};

/** Block explorers by chain id, from the config's chain profiles (no explorer locally). */
const EXPLORERS = new Map<number, string>();
for (const env of ["sandbox", "staging", process.env.CERTA_ENV ?? "local"]) {
  try {
    const c = load(env);
    if (c.chain.explorerUrl) EXPLORERS.set(c.chain.id, c.chain.explorerUrl.replace(/\/+$/, ""));
  } catch {
    // A profile that needs more settings (production) is skipped.
  }
}

export function txUrl(chainId: number, hash: string): string | null {
  const base = EXPLORERS.get(chainId);
  return base ? `${base}/tx/${hash}` : null;
}

export function addressUrl(chainId: number, address: string): string | null {
  const base = EXPLORERS.get(chainId);
  return base ? `${base}/address/${address}` : null;
}

/** The chain the sandbox runs on, for addresses shown outside a lock. */
export const CHAIN_ID = config.chain.id;

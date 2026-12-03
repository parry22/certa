import { ConfigError, loadConfig, type CertaConfig } from "@certa/config";
import type { Address } from "viem";
import type { PoolNetwork } from "./network";

/**
 * The pool runs on Arc testnet unless CERTA_POOL_ENV names another config profile
 * ("staging" and "sandbox" are Arc testnet, "local" is an Arc fork on 127.0.0.1:8545).
 * Deliberately not CERTA_ENV: the repo's .env sets that to "local" for the services, and the
 * pool page should show the testnet pool. CERTA_POOL_RPC_URL overrides the server's RPC
 * (it never reaches the browser, so it may carry a key).
 */
export function poolEnv(): string {
  return process.env.CERTA_POOL_ENV || "staging";
}

export function serverRpcUrl(n: PoolNetwork): string {
  return process.env.CERTA_POOL_RPC_URL || n.rpcUrl;
}

export type NetworkResult =
  { ok: true; network: PoolNetwork; config: CertaConfig } | { ok: false; reason: string };

export function loadPoolNetwork(): NetworkResult {
  let config: CertaConfig;
  try {
    config = loadConfig(
      {
        CERTA_ENV: poolEnv(),
        CERTA_DEPLOYMENT: "main",
        CERTA_PRODUCT_NAME: process.env.CERTA_PRODUCT_NAME,
        ALLOW_MAINNET: process.env.ALLOW_MAINNET,
        // loadConfig requires these for the services; the pool app uses neither.
        DATABASE_URL: "unused://pool",
        REDIS_URL: "unused://pool",
      },
      poolEnv() === "local" ? {} : { localDeploymentsFile: null },
    );
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof ConfigError ? err.message : "The pool's configuration is invalid.",
    };
  }
  const c = config.contracts;
  const addr = (name: string) => (c[name] ? (c[name] as Address) : null);
  return {
    ok: true,
    config,
    network: {
      chainId: config.chain.id,
      chainName: config.chain.name,
      rpcUrl: config.chain.rpcUrl,
      explorerUrl: config.chain.explorerUrl ?? null,
      minMaxFeePerGasWei: config.chain.minMaxFeePerGasWei,
      testnet: config.env !== "production",
      usdc: config.tokens.USDC.address as Address,
      pool: addr("CertaPool"),
      riskManager: addr("RiskManager"),
      lockManager: addr("LockManager"),
      feeRouter: addr("FeeRouter"),
    },
  };
}

/**
 * Server-only setup: which deployment to use, and the demo's operator key.
 *
 * STOCKS_CHAIN: "base-sepolia" (default; addresses from @certa/config, key 84532-sandbox) or
 *   "local" (anvil on 127.0.0.1:8545, contracts/deployments/31337-sandbox.json).
 * STOCKS_RPC_URL: optional server RPC (never sent to the browser).
 * STOCKS_OPERATOR_PRIVATE_KEY: a Base-Sepolia-only key holding PRICER, COMPLIANCE, KEEPER and
 *   TIME_TRAVEL on the demo deployment, with a little test ETH for Pyth updates, KYB and time
 *   travel. An encrypted Vercel variable; never logged, never sent to the browser.
 * PYTH_API_KEY: Pyth Hermes key (Hermes needs one since Pyth's August 2026 upgrade).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { deploymentAddresses } from "@certa/config";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  type Address,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { toChain, type StocksNetwork } from "./network";
import { STOCKS, pairIdOf } from "./stocks";

export type NetworkResult = { ok: true; network: StocksNetwork } | { ok: false; reason: string };

const BASE_SEPOLIA = {
  chainId: 84532,
  chainName: "Base Sepolia",
  rpcUrl: "https://sepolia.base.org",
  explorerUrl: "https://sepolia.basescan.org",
  key: "84532-sandbox",
};

function isLocal(): boolean {
  return process.env.STOCKS_CHAIN === "local";
}

function localAddresses(): Record<string, string> | undefined {
  const file = path.resolve(process.cwd(), "../../contracts/deployments/31337-sandbox.json");
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  } catch {
    return undefined;
  }
}

export function loadNetwork(): NetworkResult {
  const local = isLocal();
  const a = local ? localAddresses() : deploymentAddresses(BASE_SEPOLIA.key);
  if (!a?.LockManager) {
    return {
      ok: false,
      reason: local
        ? "No local deployment: run pnpm --filter @certa/contracts deploy:stocks:local."
        : "The Stock Locks contracts are not deployed on Base Sepolia yet.",
    };
  }
  const need = (k: string): Address => {
    const v = a[k];
    if (!v) throw new Error(`deployment is missing ${k}`);
    return getAddress(v);
  };
  try {
    return {
      ok: true,
      network: {
        chainId: local ? 31337 : BASE_SEPOLIA.chainId,
        chainName: local ? "Local (anvil)" : BASE_SEPOLIA.chainName,
        rpcUrl: local ? process.env.STOCKS_RPC_URL || "http://127.0.0.1:8545" : BASE_SEPOLIA.rpcUrl,
        explorerUrl: local ? null : BASE_SEPOLIA.explorerUrl,
        contracts: {
          lockManager: need("LockManager"),
          settlement: need("Settlement"),
          oracle: need("OracleAdapter"),
          pool: need("CertaPool"),
          pyth: need("Pyth"),
          usdc: need("TestUSDC"),
        },
        markets: STOCKS.map((s) => ({
          symbol: s.symbol,
          name: s.name,
          token: s.token,
          tokenAddress: need(`Stock_${s.token}`),
          pairId: pairIdOf(s),
          pythId: s.pythId,
        })),
      },
    };
  } catch (err) {
    return { ok: false, reason: String(err) };
  }
}

export function serverRpcUrl(n: StocksNetwork): string {
  return process.env.STOCKS_RPC_URL || n.rpcUrl;
}

export function publicClient(n: StocksNetwork): PublicClient {
  return createPublicClient({
    chain: toChain(n, serverRpcUrl(n)),
    transport: http(serverRpcUrl(n), { timeout: 15_000 }),
  });
}

export function operatorAccount(): PrivateKeyAccount | null {
  const key = process.env.STOCKS_OPERATOR_PRIVATE_KEY;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) return null;
  return privateKeyToAccount(key as `0x${string}`);
}

export function operatorWallet(n: StocksNetwork, account: PrivateKeyAccount): WalletClient {
  return createWalletClient({
    account,
    chain: toChain(n, serverRpcUrl(n)),
    transport: http(serverRpcUrl(n), { timeout: 15_000 }),
  });
}

/** Prices come from Pyth's Hermes on Base Sepolia; the local chain's MockPyth is set directly. */
export function priceSource(n: StocksNetwork): "hermes" | "mock" {
  return n.chainId === 31337 ? "mock" : "hermes";
}

/**
 * Vercel's visitor country (two-letter code), or null off Vercel. The demo refuses quotes
 * to US visitors: projects that enable trading for US users are not eligible, and tokenized
 * stocks are not offered to US persons.
 */
export function visitorCountry(headers: Headers): string | null {
  return headers.get("x-vercel-ip-country");
}

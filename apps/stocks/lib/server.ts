/**
 * Server-only setup: which deployment to use, the demo's operator key, and Base mainnet
 * (where the real B20 NAV feeds live).
 *
 * STOCKS_CHAIN: "base-sepolia" (default; addresses from @certa/config, key 84532-sandbox) or
 *   "local" (anvil, contracts/deployments/31337-sandbox.json).
 * STOCKS_RPC_URL: optional server RPC for the demo chain (never sent to the browser).
 * STOCKS_MAINNET_RPC_URL: Base mainnet RPC the NAV feeds are read from (default: public).
 * STOCKS_OPERATOR_PRIVATE_KEY: a Base-Sepolia-only key holding PRICER, COMPLIANCE, KEEPER,
 *   FEEDER and TIME_TRAVEL on the demo deployment. An encrypted Vercel variable; never
 *   logged, never sent to the browser.
 * CDP_PAYMASTER_URL: Coinbase Developer Platform paymaster (it carries an API key: server
 *   only, reached through /api/paymaster).
 * NEXT_PUBLIC_BUILDER_CODE: the Base Builder Code (bc_…), attributed on every transaction.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { deploymentAddresses } from "@certa/config";
import { deploymentFrom } from "@certa/stock-locks";
import { Attribution } from "ox/erc8021";
import {
  createPublicClient,
  createWalletClient,
  http,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { base } from "viem/chains";
import { toChain, type StocksNetwork } from "./network";

export type NetworkResult = { ok: true; network: StocksNetwork } | { ok: false; reason: string };

const BASE_SEPOLIA = {
  chainId: 84532,
  chainName: "Base Sepolia",
  rpcUrl: "https://sepolia.base.org",
  explorerUrl: "https://sepolia.basescan.org",
  key: "84532-sandbox",
};

function localAddresses(): Record<string, string> | undefined {
  const file = path.resolve(process.cwd(), "../../contracts/deployments/31337-sandbox.json");
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  } catch {
    return undefined;
  }
}

/** The Builder Code as an ERC-8021 data suffix, or null if none is configured. */
export function builderSuffix(): Hex | null {
  const code = process.env.NEXT_PUBLIC_BUILDER_CODE?.trim();
  if (!code || !/^[A-Za-z0-9_-]{1,64}$/.test(code)) return null;
  return Attribution.toDataSuffix({ codes: [code] });
}

export function paymasterUrl(): string | null {
  const url = process.env.CDP_PAYMASTER_URL?.trim();
  return url && url.startsWith("https://") ? url : null;
}

export function loadNetwork(): NetworkResult {
  const local = process.env.STOCKS_CHAIN === "local";
  const a = local ? localAddresses() : deploymentAddresses(BASE_SEPOLIA.key);
  if (!a?.StockLockManager) {
    return {
      ok: false,
      reason: local
        ? "No local deployment: run pnpm --filter @certa/contracts deploy:stocks:local."
        : "The Stock Locks contracts are not deployed on Base Sepolia yet.",
    };
  }
  try {
    const chainId = local ? 31337 : BASE_SEPOLIA.chainId;
    return {
      ok: true,
      network: {
        chainId,
        chainName: local ? "Local (anvil)" : BASE_SEPOLIA.chainName,
        rpcUrl: local ? process.env.STOCKS_RPC_URL || "http://127.0.0.1:8546" : BASE_SEPOLIA.rpcUrl,
        explorerUrl: local ? null : BASE_SEPOLIA.explorerUrl,
        deployment: deploymentFrom(chainId, a, true),
        sponsored: Boolean(paymasterUrl()),
        builderSuffix: builderSuffix(),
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

let mainnet: PublicClient | undefined;
/** Base mainnet, where the real Chainlink B20 NAV feeds and B20 tokens are read. */
export function mainnetClient(): PublicClient {
  mainnet ??= createPublicClient({
    chain: base,
    transport: http(process.env.STOCKS_MAINNET_RPC_URL || "https://mainnet.base.org", {
      timeout: 10_000,
    }),
  }) as PublicClient;
  return mainnet;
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
    // The operator's own transactions (mirroring, KYB, time travel) carry the Builder Code too.
    dataSuffix: builderSuffix() ?? undefined,
  });
}

/**
 * Vercel's visitor country (two-letter code), or null off Vercel. Quotes are refused to US
 * visitors: projects that enable trading for US users are not eligible, and tokenized stocks
 * are not offered to US persons.
 */
export function visitorCountry(headers: Headers): string | null {
  return headers.get("x-vercel-ip-country");
}

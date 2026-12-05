/**
 * Which chain and contracts the pool app talks to, from @certa/config. Plain data, safe to
 * pass to client components (no secrets, no private RPC URL).
 */
import { defineChain, type Address, type Chain } from "viem";

export interface PoolNetwork {
  chainId: number;
  chainName: string;
  /** Public RPC, used by the browser and to add the chain to a wallet. */
  rpcUrl: string;
  explorerUrl: string | null;
  /** Arc's mempool drops transactions with maxFeePerGas under this (wei, decimal string). */
  minMaxFeePerGasWei: string;
  testnet: boolean;
  usdc: Address;
  pool: Address | null;
  riskManager: Address | null;
  lockManager: Address | null;
  feeRouter: Address | null;
}

/** Multicall3 is at the same address on every Arc network (and on a fork of one). */
const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

/** A viem chain for the network; USDC is Arc's native gas token (18 decimals natively). */
export function toChain(n: PoolNetwork, rpcUrl: string = n.rpcUrl): Chain {
  return defineChain({
    id: n.chainId,
    name: n.chainName,
    nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    ...(n.explorerUrl
      ? { blockExplorers: { default: { name: "Explorer", url: n.explorerUrl } } }
      : {}),
    contracts: { multicall3: { address: MULTICALL3 } },
    testnet: n.testnet,
  });
}

/** A chain's name as the page shows it ("Arc Testnet" shows as "Arc"). */
export function chainLabel(name: string): string {
  return name.replace(/\s*\btestnet\b/i, "").trim() || name;
}

export function txUrl(n: Pick<PoolNetwork, "explorerUrl">, hash: string): string | null {
  return n.explorerUrl ? `${n.explorerUrl}/tx/${hash}` : null;
}

export function addressUrl(n: Pick<PoolNetwork, "explorerUrl">, address: string): string | null {
  return n.explorerUrl ? `${n.explorerUrl}/address/${address}` : null;
}

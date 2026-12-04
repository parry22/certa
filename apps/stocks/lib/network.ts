/**
 * Which chain and contracts the demo talks to, and what the browser may know about the
 * server's setup. Plain data, safe to pass to client components (no secrets, no private RPC).
 */
import type { Deployment } from "@certa/stock-locks";
import { defineChain, type Address, type Chain, type Hex } from "viem";

export interface StocksNetwork {
  chainId: number;
  chainName: string;
  rpcUrl: string;
  explorerUrl: string | null;
  deployment: Deployment;
  /** A CDP paymaster is configured: Base Account transactions are sponsored. */
  sponsored: boolean;
  /** ERC-8021 data suffix carrying the Base Builder Code, appended to every transaction. */
  builderSuffix: Hex | null;
}

const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

export function toChain(
  n: Pick<StocksNetwork, "chainId" | "chainName" | "explorerUrl" | "rpcUrl">,
  rpcUrl = n.rpcUrl,
): Chain {
  return defineChain({
    id: n.chainId,
    name: n.chainName,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    ...(n.explorerUrl
      ? { blockExplorers: { default: { name: "Explorer", url: n.explorerUrl } } }
      : {}),
    contracts: { multicall3: { address: MULTICALL3 } },
    testnet: true,
  });
}

export function txUrl(n: Pick<StocksNetwork, "explorerUrl">, hash: string): string | null {
  return n.explorerUrl ? `${n.explorerUrl}/tx/${hash}` : null;
}

export function addressUrl(n: Pick<StocksNetwork, "explorerUrl">, address: string): string | null {
  return n.explorerUrl ? `${n.explorerUrl}/address/${address}` : null;
}

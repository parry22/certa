/**
 * Which chain and contracts the demo talks to. Plain data, safe to pass to client components
 * (no secrets, no private RPC URL).
 */
import { defineChain, type Address, type Chain, type Hex } from "viem";

export interface StockMarket {
  symbol: string;
  name: string;
  token: string;
  tokenAddress: Address;
  pairId: Hex;
  pythId: Hex;
}

export interface StocksNetwork {
  chainId: number;
  chainName: string;
  rpcUrl: string;
  explorerUrl: string | null;
  contracts: {
    lockManager: Address;
    settlement: Address;
    oracle: Address;
    pool: Address;
    pyth: Address;
    usdc: Address;
  };
  markets: StockMarket[];
}

const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

export function toChain(n: StocksNetwork, rpcUrl: string = n.rpcUrl): Chain {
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

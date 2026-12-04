/** Last Pyth prices on-chain for the page header, read on the server. */
import { pythAbi } from "./abi";
import type { StocksNetwork } from "./network";
import { publicClient } from "./server";

export interface LastPrice {
  symbol: string;
  /** USD per share, 8 decimals, or null if never posted on this chain. */
  priceE8: string | null;
  publishTime: number | null;
}

export async function readLastPrices(n: StocksNetwork): Promise<LastPrice[]> {
  const client = publicClient(n);
  const results = await client
    .multicall({
      allowFailure: true,
      contracts: n.markets.map((m) => ({
        address: n.contracts.pyth,
        abi: pythAbi,
        functionName: "getPriceUnsafe" as const,
        args: [m.pythId] as const,
      })),
    })
    .catch(() => n.markets.map(() => ({ status: "failure" as const })));
  return n.markets.map((m, i) => {
    const r = results[i];
    if (!r || r.status !== "success" || !("result" in r)) {
      return { symbol: m.symbol, priceE8: null, publishTime: null };
    }
    const p = r.result as { price: bigint; expo: number; publishTime: bigint };
    const shift = 8 + p.expo;
    const e8 = shift >= 0 ? p.price * 10n ** BigInt(shift) : p.price / 10n ** BigInt(-shift);
    return { symbol: m.symbol, priceE8: e8.toString(), publishTime: Number(p.publishTime) };
  });
}

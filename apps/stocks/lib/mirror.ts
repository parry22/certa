/**
 * Keeps the Base Sepolia stand-ins in step with Base mainnet: each MirroredNavFeed copies
 * its Chainlink "Base Tokenized Equities" feed (answer and updatedAt), and each stand-in B20
 * token copies its mainnet token's corporate-action multiplier. Done on demand, before a
 * quote, by the operator key (FEEDER).
 */
import {
  b20TokenAbi,
  navFeedAbi,
  readMarket,
  stockBySymbol,
  type MarketRead,
  type Symbol,
} from "@certa/stock-locks";
import type { Hash, PublicClient } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import type { StocksNetwork } from "./network";
import { mainnetClient, operatorWallet } from "./server";

export interface MainnetRead {
  answer: bigint; // 8 decimals
  updatedAt: number;
  multiplier: bigint;
}

export async function readMainnet(symbol: Symbol): Promise<MainnetRead> {
  const stock = stockBySymbol(symbol);
  if (!stock) throw new Error(`Unknown stock ${symbol}`);
  const client = mainnetClient();
  const [round, multiplier] = await Promise.all([
    client.readContract({
      address: stock.mainnetFeed,
      abi: navFeedAbi,
      functionName: "latestRoundData",
    }),
    client.readContract({
      address: stock.mainnetToken,
      abi: b20TokenAbi,
      functionName: "multiplier",
    }),
  ]);
  return { answer: round[1], updatedAt: Number(round[3]), multiplier };
}

/**
 * Bring a stand-in feed and token up to date with mainnet. Returns the transactions sent
 * (none if already current) and the market as the contracts now see it.
 */
export async function syncStock(
  n: StocksNetwork,
  client: PublicClient,
  operator: PrivateKeyAccount,
  symbol: Symbol,
): Promise<{ txs: Hash[]; market: MarketRead }> {
  const d = n.deployment;
  const feed = d.feeds[symbol];
  const token = d.tokens[symbol];
  if (!feed || !token) throw new Error(`${symbol} is not deployed`);
  const [main, local, block] = await Promise.all([
    readMainnet(symbol),
    readMarket(client, d, symbol),
    client.getBlock(),
  ]);
  const wallet = operatorWallet(n, operator);
  const txs: Hash[] = [];
  // The stand-in refuses a time ahead of its chain; mainnet can be a block ahead.
  const updatedAt = BigInt(Math.min(main.updatedAt, Number(block.timestamp)));
  if (updatedAt > BigInt(local.navUpdatedAt) && main.answer > 0n) {
    txs.push(
      await wallet.writeContract({
        account: operator,
        chain: wallet.chain,
        address: feed,
        abi: navFeedAbi,
        functionName: "mirror",
        args: [main.answer, updatedAt],
      }),
    );
  }
  if (main.multiplier !== local.multiplier && main.multiplier > 0n) {
    txs.push(
      await wallet.writeContract({
        account: operator,
        chain: wallet.chain,
        address: token,
        abi: b20TokenAbi,
        functionName: "setMultiplier",
        args: [main.multiplier],
      }),
    );
  }
  for (const hash of txs) {
    const r = await client.waitForTransactionReceipt({ hash, timeout: 30_000 });
    if (r.status !== "success") throw new Error("Mirroring the mainnet NAV failed on-chain.");
  }
  return { txs, market: txs.length ? await readMarket(client, d, symbol) : local };
}

/**
 * Sandbox only: publish the latest mainnet NAV again, stamped with the chain's current time,
 * so a lock time-travelled to "now" has a first price at or after its maturity to settle at
 * (mainnet may not print again until the market reopens).
 */
export async function reprintNow(
  n: StocksNetwork,
  client: PublicClient,
  operator: PrivateKeyAccount,
  symbol: Symbol,
): Promise<{ hash: Hash; roundId: bigint }> {
  const feed = n.deployment.feeds[symbol];
  if (!feed) throw new Error(`${symbol} is not deployed`);
  const [main, block] = await Promise.all([readMainnet(symbol), client.getBlock()]);
  const wallet = operatorWallet(n, operator);
  const hash = await wallet.writeContract({
    account: operator,
    chain: wallet.chain,
    address: feed,
    abi: navFeedAbi,
    functionName: "mirror",
    args: [main.answer, block.timestamp],
  });
  const r = await client.waitForTransactionReceipt({ hash, timeout: 30_000 });
  if (r.status !== "success") throw new Error("Publishing the settlement NAV failed on-chain.");
  const roundId = await client.readContract({
    address: feed,
    abi: navFeedAbi,
    functionName: "latestRound",
  });
  return { hash, roundId };
}

/**
 * Server-side reads of the pool, its risk limits and the fees paid into it. Every figure is
 * read from the chain (or, for fee history, from the explorer's event index); nothing here
 * is hard-coded.
 */
import { createPublicClient, decodeEventLog, http, toEventSelector, zeroAddress } from "viem";
import type { Address, Hex } from "viem";
import { feeRouterAbi, lockManagerAbi, poolAbi, riskManagerAbi } from "./abi";
import { toChain, type PoolNetwork } from "./network";

export interface RiskLimits {
  maxPerLock: bigint;
  maxPerCustomer: bigint;
  maxNetPerPair: bigint;
  maxUtilisationBps: bigint;
  paused: boolean;
  address: Address;
}

export interface FeeHistory {
  toPool: bigint;
  locks: number;
  /** True when the explorer returned its page limit, so the sum may be partial. */
  partial: boolean;
}

export interface PoolSnapshot {
  blockNumber: bigint;
  blockTime: bigint;
  totalAssets: bigint;
  totalSupply: bigint;
  reservedAssets: bigint;
  liquidFreeAssets: bigint | null;
  claimableUnderCap: bigint | null;
  withdrawalNotice: bigint;
  queuedShares: bigint | null;
  hedgeOutstanding: bigint | null;
  asset: Address;
  risk: RiskLimits | null;
  /** LockManager reserveBps: pool capital reserved per lock, bps of the USDC notional. */
  reserveBps: bigint | null;
  /** FeeRouter poolShareBps: the pool's share of each lock fee. */
  poolShareBps: bigint | null;
  fees: FeeHistory | null;
}

export type PoolRead =
  | { status: "ok"; snapshot: PoolSnapshot }
  | { status: "not-deployed" }
  | { status: "unavailable"; reason: string };

const ok = <T>(r: { status: string; result?: unknown }): T | null =>
  r.status === "success" ? (r.result as T) : null;

export async function readPool(n: PoolNetwork, rpcUrl: string): Promise<PoolRead> {
  if (!n.pool) return { status: "not-deployed" };
  const pool = n.pool;
  const client = createPublicClient({
    chain: toChain(n, rpcUrl),
    transport: http(rpcUrl, { timeout: 8_000, retryCount: 1 }),
  });

  try {
    const block = await client.getBlock({ blockTag: "latest" });
    const p = { address: pool, abi: poolAbi } as const;
    const r = await client.multicall({
      blockNumber: block.number,
      allowFailure: true,
      contracts: [
        { ...p, functionName: "totalAssets" },
        { ...p, functionName: "totalSupply" },
        { ...p, functionName: "reservedAssets" },
        { ...p, functionName: "liquidFreeAssets" },
        { ...p, functionName: "claimableUnderCap" },
        { ...p, functionName: "withdrawalNotice" },
        { ...p, functionName: "queuedShares" },
        { ...p, functionName: "hedgeOutstanding" },
        { ...p, functionName: "riskManager" },
        { ...p, functionName: "asset" },
      ],
    });
    const totalAssets = ok<bigint>(r[0]!);
    const totalSupply = ok<bigint>(r[1]!);
    const reservedAssets = ok<bigint>(r[2]!);
    const notice = ok<bigint>(r[5]!);
    const asset = ok<Address>(r[9]!);
    if (
      totalAssets === null ||
      totalSupply === null ||
      reservedAssets === null ||
      notice === null ||
      !asset
    ) {
      return { status: "unavailable", reason: "The pool contract did not answer the basic reads." };
    }

    // The pool's own RiskManager is authoritative; config is only a fallback.
    const rmAddress = ok<Address>(r[8]!) ?? n.riskManager;
    const [risk, reserveBps, poolShareBps, fees] = await Promise.all([
      rmAddress && rmAddress !== zeroAddress ? readRisk(client, rmAddress, block.number) : null,
      n.lockManager
        ? client
            .readContract({
              address: n.lockManager,
              abi: lockManagerAbi,
              functionName: "params",
              blockNumber: block.number,
            })
            .then((x) => BigInt(x[4]))
            .catch(() => null)
        : null,
      n.feeRouter
        ? client
            .readContract({
              address: n.feeRouter,
              abi: feeRouterAbi,
              functionName: "poolShareBps",
              blockNumber: block.number,
            })
            .then((x) => BigInt(x))
            .catch(() => null)
        : null,
      n.feeRouter && n.explorerUrl ? readFeeHistory(n.explorerUrl, n.feeRouter) : null,
    ]);

    return {
      status: "ok",
      snapshot: {
        blockNumber: block.number,
        blockTime: block.timestamp,
        totalAssets,
        totalSupply,
        reservedAssets,
        liquidFreeAssets: ok<bigint>(r[3]!),
        claimableUnderCap: ok<bigint>(r[4]!),
        withdrawalNotice: BigInt(notice),
        queuedShares: ok<bigint>(r[6]!),
        hedgeOutstanding: ok<bigint>(r[7]!),
        asset,
        risk,
        reserveBps,
        poolShareBps,
        fees,
      },
    };
  } catch (err) {
    return {
      status: "unavailable",
      reason: err instanceof Error ? firstLineNoUrls(err.message) : "The chain did not answer.",
    };
  }
}

/**
 * The first line of an error message with every URL replaced by `<url>`. The reason is logged,
 * and CERTA_POOL_RPC_URL may carry a provider key in its path or query.
 */
export function firstLineNoUrls(message: string): string {
  return (message.split("\n")[0] ?? "").replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "<url>");
}

async function readRisk(
  client: ReturnType<typeof createPublicClient>,
  address: Address,
  blockNumber: bigint,
): Promise<RiskLimits | null> {
  try {
    const [limits, paused] = await Promise.all([
      client.readContract({ address, abi: riskManagerAbi, functionName: "limits", blockNumber }),
      client.readContract({ address, abi: riskManagerAbi, functionName: "paused", blockNumber }),
    ]);
    return {
      maxPerLock: limits[0],
      maxPerCustomer: limits[1],
      maxNetPerPair: limits[2],
      maxUtilisationBps: BigInt(limits[3]),
      paused,
      address,
    };
  } catch {
    return null;
  }
}

const FEE_TOPIC = toEventSelector(
  "FeeDistributed(uint256,bytes32,uint256,uint256,uint256,uint256)",
);
/** Blockscout returns at most this many logs per call. */
const EXPLORER_PAGE = 1000;

interface ExplorerLog {
  data: Hex;
  topics: Array<Hex | null>;
  blockNumber: string;
  transactionHash: string;
  logIndex: string;
}

/**
 * Lock fees paid to the pool: the sum of `toPool` over FeeRouter's FeeDistributed events.
 * Arc's RPC limits eth_getLogs to a few thousand blocks, so the history comes from the
 * explorer's (Blockscout) logs API instead, paged by block. Null when it cannot be read.
 */
async function readFeeHistory(explorerUrl: string, feeRouter: Address): Promise<FeeHistory | null> {
  const seen = new Set<string>();
  let toPool = 0n;
  let fromBlock = 0n;
  let partial = false;
  try {
    for (let page = 0; page < 10; page++) {
      const url =
        `${explorerUrl}/api?module=logs&action=getLogs&fromBlock=${fromBlock}&toBlock=latest` +
        `&address=${feeRouter}&topic0=${FEE_TOPIC}`;
      const res = await fetch(url, {
        next: { revalidate: 30 },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { status?: string; message?: string; result?: unknown };
      if (!Array.isArray(body.result)) {
        // Blockscout answers "No logs found" with status 0 and an empty or null result.
        if (body.message && /no logs/i.test(body.message)) break;
        return null;
      }
      const logs = body.result as ExplorerLog[];
      for (const log of logs) {
        const key = `${log.transactionHash}:${log.logIndex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const topics = log.topics.filter((t): t is Hex => t !== null);
        const ev = decodeEventLog({
          abi: feeRouterAbi,
          eventName: "FeeDistributed",
          data: log.data,
          topics: topics as [Hex, ...Hex[]],
        });
        toPool += ev.args.toPool;
      }
      if (logs.length < EXPLORER_PAGE) break;
      const last = BigInt(logs[logs.length - 1]!.blockNumber);
      if (last === fromBlock) {
        partial = true;
        break;
      }
      fromBlock = last;
      partial = page === 9;
    }
    return { toPool, locks: seen.size, partial };
  } catch {
    return null;
  }
}

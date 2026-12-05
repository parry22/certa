import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  fallback,
  hexToString,
  http,
  type Address,
  type Hex,
  type Transport,
} from "viem";
import type { CertaConfig } from "@certa/config";

/**
 * The transport for reads on the quote path: the configured RPC first, then each fallback in
 * order when it fails or rate-limits ("Request exceeds defined limit" on Arc's public RPC). A
 * quote then answers from another RPC instead of a 500 after the retries. Writes keep rpcUrl.
 */
export function readTransport(chain: CertaConfig["chain"]): Transport {
  const urls = [chain.rpcUrl, ...(chain.rpcFallbackUrls ?? [])];
  if (urls.length === 1) return http(chain.rpcUrl);
  return fallback(
    urls.map((u) => http(u, { retryCount: 0, timeout: 4_000 })),
    { retryCount: 1 },
  );
}

/** Which limit a lock would break, with the reason in plain words for the response. */
export interface LimitBreach {
  limit:
    "PER_LOCK" | "PER_CUSTOMER" | "NET_PER_PAIR" | "POOL_UTILISATION" | "PAUSED" | "PAIR_PAUSED";
  message: string;
}

export interface RiskCheckInput {
  customer: Address;
  pairId: Hex;
  side: number;
  usdcNotional: bigint;
  reserve: bigint;
}

export interface RiskReader {
  /** null when the lock fits every limit. */
  check(input: RiskCheckInput): Promise<LimitBreach | null>;
  /** Signed net exposure on the pair, USDC minor units (positive: customers net sell USDC). */
  netExposure(pairId: Hex): Promise<bigint>;
}

const usd = (minor: bigint) => `$${(minor / 1_000_000n).toLocaleString("en-US")}`;

/**
 * The largest USDC notional the pool can back now: the reserve still free under the
 * utilisation cap, divided by the share of each lock the pool reserves. USDC minor units.
 */
export function poolCapacity(
  totalAssets: bigint,
  reservedAssets: bigint,
  maxUtilisationBps: bigint,
  reserveBps: bigint,
): bigint {
  const room = (totalAssets * maxUtilisationBps) / 10_000n - reservedAssets;
  if (room <= 0n || reserveBps <= 0n) return 0n;
  return (room * 10_000n) / reserveBps;
}

/** At least $1 of room: a figure worth showing. Below it the pool takes nothing for now. */
const MIN_USEFUL_CAPACITY = 1_000_000n;

export function breach(
  limit: string,
  attempted = 0n,
  max = 0n,
  /** POOL_UTILISATION only: the largest notional that still fits, when it could be read. */
  capacity?: bigint,
): LimitBreach {
  switch (limit) {
    case "PER_LOCK":
      return { limit, message: `This lock is above the ${usd(max)} per-lock limit.` };
    case "PER_CUSTOMER":
      return {
        limit,
        message: `This lock would take the customer's open locks to ${usd(attempted)}, above the ${usd(max)} limit.`,
      };
    case "NET_PER_PAIR":
      return {
        limit,
        message: `This lock would take net exposure on the pair above the ${usd(max)} limit. A lock in the opposite direction is still possible.`,
      };
    case "POOL_UTILISATION":
      if (capacity === undefined) {
        return {
          limit,
          message: "The pool backing locks is at its utilisation limit. Try a smaller amount.",
        };
      }
      return {
        limit,
        message:
          capacity >= MIN_USEFUL_CAPACITY
            ? `The pool can back up to ${usd(capacity)} right now. Lock that amount or less.`
            : "The pool backing locks is full right now. Try again once open locks settle.",
      };
    case "PAIR_PAUSED":
      return { limit, message: "New locks on this pair are paused. Existing locks still settle." };
    default:
      return { limit: "PAUSED", message: "New locks are paused. Existing locks still settle." };
  }
}

const RISK_ABI = [
  {
    type: "function",
    name: "checkNewLock",
    stateMutability: "view",
    inputs: [
      { name: "customer", type: "address" },
      { name: "pairId", type: "bytes32" },
      { name: "side", type: "uint8" },
      { name: "usdcNotional", type: "uint256" },
      { name: "reserve", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "totalAssets",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "reservedAssets",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "netExposure",
    stateMutability: "view",
    inputs: [{ name: "pairId", type: "bytes32" }],
    outputs: [{ type: "int256" }],
  },
  { type: "error", name: "NewLocksPaused", inputs: [] },
  { type: "error", name: "PairIsPaused", inputs: [{ name: "pairId", type: "bytes32" }] },
  {
    type: "error",
    name: "LimitExceeded",
    inputs: [
      { name: "limit", type: "bytes32" },
      { name: "attempted", type: "uint256" },
      { name: "max", type: "uint256" },
    ],
  },
] as const;

/** Reads RiskManager on Arc: the same check createLock will run, before anything is signed. */
export function chainRiskReader(config: CertaConfig): RiskReader {
  const address = config.contracts.RiskManager as Address | undefined;
  if (!address) throw new Error("RiskManager address missing from config");
  const pool = config.contracts.CertaPool as Address | undefined;
  const client = createPublicClient({ transport: http(config.chain.rpcUrl) });
  /** How much the pool can still back; undefined when it cannot be read (then no figure). */
  async function capacity(maxUtilisationBps: bigint): Promise<bigint | undefined> {
    if (!pool) return undefined;
    try {
      const [total, reserved] = await Promise.all([
        client.readContract({ address: pool, abi: RISK_ABI, functionName: "totalAssets" }),
        client.readContract({ address: pool, abi: RISK_ABI, functionName: "reservedAssets" }),
      ]);
      return poolCapacity(total, reserved, maxUtilisationBps, BigInt(config.risk.poolReserveBps));
    } catch {
      return undefined;
    }
  }
  return {
    async check(i) {
      try {
        await client.readContract({
          address,
          abi: RISK_ABI,
          functionName: "checkNewLock",
          args: [i.customer, i.pairId, i.side, i.usdcNotional, i.reserve],
        });
        return null;
      } catch (e) {
        const revert =
          e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
        if (revert instanceof ContractFunctionRevertedError && revert.data) {
          const { errorName, args } = revert.data;
          if (errorName === "NewLocksPaused") return breach("PAUSED");
          if (errorName === "PairIsPaused") return breach("PAIR_PAUSED");
          if (errorName === "LimitExceeded" && args) {
            const [limit, attempted, max] = args as readonly [Hex, bigint, bigint];
            const name = hexToString(limit, { size: 32 }).replace(/\0+$/, "");
            return breach(
              name,
              attempted,
              max,
              name === "POOL_UTILISATION" ? await capacity(max) : undefined,
            );
          }
        }
        throw e;
      }
    },
    async netExposure(pairId) {
      return client.readContract({
        address,
        abi: RISK_ABI,
        functionName: "netExposure",
        args: [pairId],
      });
    },
  };
}

/** The same limits from config with an in-memory book, for local runs and tests. */
export class MemoryRiskReader implements RiskReader {
  readonly customer = new Map<string, bigint>();
  net = 0n;
  paused = false;
  constructor(private readonly config: CertaConfig) {}
  async check(i: RiskCheckInput): Promise<LimitBreach | null> {
    const r = this.config.risk;
    if (this.paused) return breach("PAUSED");
    const perLock = BigInt(r.maxPerLockUsdcMinor);
    if (i.usdcNotional > perLock) return breach("PER_LOCK", i.usdcNotional, perLock);
    const after = (this.customer.get(i.customer.toLowerCase()) ?? 0n) + i.usdcNotional;
    const perCustomer = BigInt(r.maxPerCustomerUsdcMinor);
    if (after > perCustomer) return breach("PER_CUSTOMER", after, perCustomer);
    const net = this.net + (i.side === 0 ? i.usdcNotional : -i.usdcNotional);
    const perPair = BigInt(r.maxNetPerPairUsdcMinor);
    if ((net < 0n ? -net : net) > perPair) return breach("NET_PER_PAIR", net, perPair);
    return null;
  }
  async netExposure(): Promise<bigint> {
    return this.net;
  }
}

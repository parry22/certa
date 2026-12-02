/**
 * The contracts as the engine sees them: event ABIs for the indexer, reads for reconciliation
 * and the risk monitor, and the RISK-role pause.
 *
 * Pausing only stops new locks (RiskManager.pause); settlement, cancellation and default keep
 * working, as the contracts guarantee. The engine never unpauses.
 */
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  parseAbi,
  toHex,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { PAIRS, type Pair } from "@certa/types";
import type { LockSide, LockStatus } from "./exposure.js";
import type { ChainLock, ChainState } from "./reconcile.js";
import type { PoolReader } from "./snapshot.js";

export const LOCK_MANAGER_EVENTS = parseAbi([
  "struct Lock { address customer; address receiver; bytes32 pairId; uint8 side; uint8 status; uint64 createdAt; uint64 maturity; address deliverToken; address receiveToken; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 usdcNotional; uint256 deposit; uint256 reserve; bytes32 partnerId; }",
  "event LockCreated(uint256 indexed lockId, address indexed customer, bytes32 indexed pairId, Lock lock, uint256 fee, uint256 partnerMarkup, uint256 quoteNonce)",
  "event LockCancelled(uint256 indexed lockId, uint256 cost, uint256 refunded)",
  "event LockClosed(uint256 indexed lockId, uint8 status)",
]);

export const LOCK_MANAGER_ABI = parseAbi([
  "struct Lock { address customer; address receiver; bytes32 pairId; uint8 side; uint8 status; uint64 createdAt; uint64 maturity; address deliverToken; address receiveToken; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 usdcNotional; uint256 deposit; uint256 reserve; bytes32 partnerId; }",
  "function getLock(uint256 lockId) view returns (Lock)",
  "function nextLockId() view returns (uint256)",
]);

export const RISK_MANAGER_ABI = parseAbi([
  "function netExposure(bytes32 pairId) view returns (int256)",
  "function paused() view returns (bool)",
  "function pause()",
]);

export const POOL_ABI = parseAbi([
  "function totalAssets() view returns (uint256)",
  "function utilisationBps() view returns (uint256)",
]);

/** keccak256 of the pair label, as LockManager and RiskManager key pairs. */
export const pairIdOf = (pair: Pair): Hex => keccak256(toHex(pair));

const PAIR_BY_ID = new Map<string, Pair>(PAIRS.map((p) => [pairIdOf(p).toLowerCase(), p]));
export function pairOfId(pairId: Hex): Pair | null {
  return PAIR_BY_ID.get(pairId.toLowerCase()) ?? null;
}

const SIDES: readonly LockSide[] = ["sell_base", "buy_base"];
const STATUSES: readonly (LockStatus | "none")[] = [
  "none",
  "active",
  "settled",
  "cancelled",
  "defaulted",
];
export const sideOf = (n: number): LockSide =>
  SIDES[n] ??
  (() => {
    throw new Error(`Unknown side ${n}`);
  })();
export const statusOf = (n: number): LockStatus | "none" =>
  STATUSES[n] ??
  (() => {
    throw new Error(`Unknown lock status ${n}`);
  })();

/** The on-chain Lock tuple, as viem decodes it. */
export interface OnchainLock {
  customer: Address;
  receiver: Address;
  pairId: Hex;
  side: number;
  status: number;
  createdAt: bigint;
  maturity: bigint;
  deliverToken: Address;
  receiveToken: Address;
  deliverAmount: bigint;
  receiveAmount: bigint;
  rate: bigint;
  usdcNotional: bigint;
  deposit: bigint;
  reserve: bigint;
  partnerId: Hex;
}

/** The EURC leg: what the customer receives when selling USDC, or delivers when buying it. */
export function eurcLeg(l: Pick<OnchainLock, "side" | "deliverAmount" | "receiveAmount">): bigint {
  return sideOf(l.side) === "sell_base" ? l.receiveAmount : l.deliverAmount;
}

export const lockKey = (chainId: number, lockId: bigint) => `${chainId}:${lockId}`;

export interface ChainAddresses {
  LockManager: Address;
  RiskManager: Address;
  CertaPool: Address;
}

export function chainAddresses(contracts: Record<string, string>): ChainAddresses {
  const need = ["LockManager", "RiskManager", "CertaPool"] as const;
  for (const n of need) if (!contracts[n]) throw new Error(`${n} address missing from config`);
  return {
    LockManager: contracts.LockManager as Address,
    RiskManager: contracts.RiskManager as Address,
    CertaPool: contracts.CertaPool as Address,
  };
}

export function publicClient(rpcUrl: string): PublicClient {
  return createPublicClient({ transport: http(rpcUrl) });
}

/** Reads every lock straight from LockManager, in batches. */
export class OnchainState implements ChainState, PoolReader {
  constructor(
    private readonly client: PublicClient,
    private readonly a: ChainAddresses,
    private readonly chainId: number,
    private readonly batch = 25,
  ) {}

  async getLock(id: bigint): Promise<OnchainLock> {
    return (await this.client.readContract({
      address: this.a.LockManager,
      abi: LOCK_MANAGER_ABI,
      functionName: "getLock",
      args: [id],
    })) as OnchainLock;
  }

  async locks(): Promise<ChainLock[]> {
    const next = await this.client.readContract({
      address: this.a.LockManager,
      abi: LOCK_MANAGER_ABI,
      functionName: "nextLockId",
    });
    const out: ChainLock[] = [];
    for (let start = 1n; start < next; start += BigInt(this.batch)) {
      const ids: bigint[] = [];
      for (let id = start; id < next && id < start + BigInt(this.batch); id++) ids.push(id);
      const locks = await Promise.all(ids.map((id) => this.getLock(id)));
      locks.forEach((l, i) => {
        const pair = pairOfId(l.pairId);
        const status = statusOf(l.status);
        if (pair === null || status === "none") return;
        out.push({
          key: lockKey(this.chainId, ids[i]!),
          pair,
          side: sideOf(l.side),
          status,
          usdcNotional: l.usdcNotional,
          eurcAmount: eurcLeg(l),
        });
      });
    }
    return out;
  }

  async netExposure(pair: Pair): Promise<bigint> {
    return this.client.readContract({
      address: this.a.RiskManager,
      abi: RISK_MANAGER_ABI,
      functionName: "netExposure",
      args: [pairIdOf(pair)],
    });
  }

  async paused(): Promise<boolean> {
    return this.client.readContract({
      address: this.a.RiskManager,
      abi: RISK_MANAGER_ABI,
      functionName: "paused",
    });
  }

  async utilisationBps(): Promise<bigint> {
    return this.client.readContract({
      address: this.a.CertaPool,
      abi: POOL_ABI,
      functionName: "utilisationBps",
    });
  }

  async totalAssets(): Promise<bigint> {
    return this.client.readContract({
      address: this.a.CertaPool,
      abi: POOL_ABI,
      functionName: "totalAssets",
    });
  }
}

/**
 * Pauses new locks with a RISK-role key. Idempotent: reads `paused` first and does nothing if
 * already paused. Waits for the receipt and throws if the transaction reverted.
 */
export class ChainPauser {
  constructor(
    private readonly client: PublicClient,
    private readonly account: Account,
    private readonly chain: Chain,
    private readonly rpcUrl: string,
    private readonly riskManager: Address,
    /** Arc drops transactions whose maxFeePerGas is under its minimum (20 gwei). */
    private readonly minMaxFeePerGas: bigint = 20_000_000_000n,
  ) {}

  async pause(): Promise<Hex | null> {
    const paused = await this.client.readContract({
      address: this.riskManager,
      abi: RISK_MANAGER_ABI,
      functionName: "paused",
    });
    if (paused) return null;
    const wallet = createWalletClient({
      account: this.account,
      chain: this.chain,
      transport: http(this.rpcUrl),
    });
    const fees = await this.client.estimateFeesPerGas().catch(() => null);
    // Twice the minimum, so a base-fee rise between estimate and inclusion cannot drop it.
    const floor = this.minMaxFeePerGas * 2n;
    const maxFeePerGas = fees && fees.maxFeePerGas > floor ? fees.maxFeePerGas : floor;
    const hash = await wallet.writeContract({
      address: this.riskManager,
      abi: RISK_MANAGER_ABI,
      functionName: "pause",
      args: [],
      maxFeePerGas,
      maxPriorityFeePerGas: fees?.maxPriorityFeePerGas ?? 1_000_000_000n,
    });
    const receipt = await this.client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`pause transaction ${hash} reverted`);
    return hash;
  }
}

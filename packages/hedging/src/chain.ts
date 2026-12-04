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
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { PAIRS, type Pair } from "@certa/types";
import type { LockSide, LockStatus } from "./exposure.js";
import type { ChainParams, ChainParamsReader } from "./config-check.js";
import type { ChainLock, ChainState } from "./reconcile.js";
import type { PoolReader } from "./snapshot.js";

export const LOCK_MANAGER_EVENTS = parseAbi([
  "struct Lock { address customer; address receiver; bytes32 pairId; uint8 side; uint8 status; uint64 createdAt; uint64 maturity; address deliverToken; address receiveToken; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 usdcNotional; uint256 deposit; uint256 reserve; bytes32 partnerId; }",
  "event LockCreated(uint256 indexed lockId, address indexed customer, bytes32 indexed pairId, Lock lock, uint256 fee, uint256 partnerMarkup, uint256 quoteNonce)",
  "event LockCancelled(uint256 indexed lockId, uint256 cost, uint256 refunded)",
  "event LockClosed(uint256 indexed lockId, uint8 status)",
  // SandboxLockManager only (developer sandbox time travel; never emitted by LockManager).
  "event MaturityAdvanced(uint256 indexed lockId, uint64 fromMaturity, uint64 toMaturity)",
  "event KybSet(address indexed account, bool approved)",
  "event PairSet(bytes32 indexed pairId, address base, address quote, bool enabled)",
  "struct Params { uint64 minTenor; uint64 maxTenor; uint16 minDepositBps; uint16 maxDepositBps; uint16 reserveBps; uint16 maxFeeBps; uint16 maxQuoteDeviationBps; uint16 maxMarkupBps; }",
  "event ParamsSet(Params params)",
]);

/**
 * WindowLockManager (window locks, 2026-12-04): LockManager's lock events plus the window and
 * each drawdown. SandboxWindowLockManager also emits MaturityAdvanced and WindowAdvanced.
 */
export const WINDOW_LOCK_MANAGER_EVENTS = parseAbi([
  "struct Lock { address customer; address receiver; bytes32 pairId; uint8 side; uint8 status; uint64 createdAt; uint64 maturity; address deliverToken; address receiveToken; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 usdcNotional; uint256 deposit; uint256 reserve; bytes32 partnerId; }",
  "event LockCreated(uint256 indexed lockId, address indexed customer, bytes32 indexed pairId, Lock lock, uint256 fee, uint256 partnerMarkup, uint256 quoteNonce)",
  "event LockWindow(uint256 indexed lockId, uint64 windowStart)",
  "event LockDrawdown(uint256 indexed lockId, uint256 usdcAmount, uint256 deliverAmount, uint256 receiveAmount, uint256 depositReleased, uint256 reserve)",
  "event LockCancelled(uint256 indexed lockId, uint256 cost, uint256 refunded)",
  "event LockClosed(uint256 indexed lockId, uint8 status)",
  "event MaturityAdvanced(uint256 indexed lockId, uint64 fromMaturity, uint64 toMaturity)",
  "event WindowAdvanced(uint256 indexed lockId, uint64 fromWindowStart, uint64 toWindowStart)",
]);

/**
 * Window lock ids start above this (WindowLockManager.ID_OFFSET), so they never collide with
 * LockManager's in the shared escrow, pool, fee router or the mirror.
 */
export const WINDOW_LOCK_ID_OFFSET = 1_000_000_000_000n;
export const isWindowLockId = (id: bigint) => id > WINDOW_LOCK_ID_OFFSET;

/** Events the indexer records (chain_event only) from the other contracts. */
export const SETTLEMENT_EVENTS = parseAbi([
  "event LockSettled(uint256 indexed lockId, address indexed receiver, address receiveToken, uint256 receiveAmount, uint256 delivered)",
  "event LockDefaulted(uint256 indexed lockId, uint256 depositSeized)",
  "event PayoutOwed(uint256 indexed lockId, address indexed receiver, address token, uint256 amount)",
  "event FloatFunded(address indexed token, address indexed from, uint256 amount)",
  "event FloatWithdrawn(address indexed token, address indexed to, uint256 amount)",
  "event GracePeriodSet(uint64 gracePeriod)",
  "event PaymentDeferred(address indexed token, address indexed to, uint256 amount)",
  "event Claimed(address indexed token, address indexed account, uint256 amount)",
]);

/** WindowSettlement: Settlement's events plus each drawdown's payment. */
export const WINDOW_SETTLEMENT_EVENTS = parseAbi([
  "event LockSettled(uint256 indexed lockId, address indexed receiver, address receiveToken, uint256 receiveAmount, uint256 delivered)",
  "event LockDefaulted(uint256 indexed lockId, uint256 depositSeized)",
  "event PayoutOwed(uint256 indexed lockId, address indexed receiver, address token, uint256 amount)",
  "event FloatFunded(address indexed token, address indexed from, uint256 amount)",
  "event FloatWithdrawn(address indexed token, address indexed to, uint256 amount)",
  "event GracePeriodSet(uint64 gracePeriod)",
  "event PaymentDeferred(address indexed token, address indexed to, uint256 amount)",
  "event Claimed(address indexed token, address indexed account, uint256 amount)",
  "event DrawdownSettled(uint256 indexed lockId, address indexed receiver, address receiveToken, uint256 receiveAmount, uint256 delivered)",
]);

export const FEE_ROUTER_EVENTS = parseAbi([
  "event FeeDistributed(uint256 indexed lockId, bytes32 indexed partnerId, uint256 fee, uint256 toPool, uint256 toProtocol, uint256 toPartner)",
  "event MarkupPaid(uint256 indexed lockId, bytes32 indexed partnerId, address payout, uint256 amount)",
  "event PartnerSet(bytes32 indexed partnerId, address payout, uint16 shareBps, bool active)",
  "event TreasurySet(address treasury)",
  "event PoolShareSet(uint16 poolShareBps)",
  "event PaymentDeferred(address indexed token, address indexed to, uint256 amount)",
  "event Claimed(address indexed token, address indexed account, uint256 amount)",
]);

export const ESCROW_EVENTS = parseAbi([
  "event DepositRecorded(uint256 indexed lockId, uint256 amount)",
  "event DepositReleased(uint256 indexed lockId, address indexed to, uint256 amount, uint256 remaining)",
  "event PaymentDeferred(address indexed token, address indexed to, uint256 amount)",
  "event Claimed(address indexed token, address indexed account, uint256 amount)",
]);

export const ORACLE_ADAPTER_EVENTS = parseAbi([
  "event PairOracleSet(bytes32 indexed pairId, (address feed, bool invert, uint32 maxStaleness) primary, (address feed, bool invert, uint32 maxStaleness) secondary, uint16 maxDeviationBps)",
]);

export const RISK_MANAGER_EVENTS = parseAbi([
  "event LimitsSet(uint256 maxPerLock, uint256 maxPerCustomer, uint256 maxNetPerPair, uint16 maxUtilisationBps)",
  "event Paused(address indexed by)",
  "event Unpaused(address indexed by)",
  "event PairPaused(bytes32 indexed pairId, address indexed by)",
  "event PairUnpaused(bytes32 indexed pairId, address indexed by)",
  "event ExposureChanged(bytes32 indexed pairId, address indexed customer, int256 netExposure, uint256 customerExposure)",
]);

export const POOL_EVENTS = parseAbi([
  "event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)",
  "event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares)",
  "event Reserved(uint256 indexed lockId, uint256 amount, uint256 reservedAssets)",
  "event ReserveReleased(uint256 indexed lockId, uint256 amount, uint256 reservedAssets)",
  "event WithdrawalRequested(uint256 indexed requestId, address indexed owner, address receiver, uint256 shares, uint64 claimableAt)",
  "event WithdrawalCancelled(uint256 indexed requestId)",
  "event WithdrawalClaimed(uint256 indexed requestId, address indexed receiver, uint256 shares, uint256 assets)",
  "event WithdrawalNoticeSet(uint64 notice)",
  "event RiskManagerSet(address riskManager)",
  "event DeferredCollected(address indexed from, uint256 amount)",
  "event HedgeVaultSet(address hedgeVault)",
  "event HedgeFunded(address indexed to, uint256 amount, uint256 hedgeOutstanding)",
  "event HedgeReturned(uint256 amount, uint256 principal, uint256 hedgeOutstanding)",
  "event HedgeWrittenOff(uint256 amount, uint256 hedgeOutstanding)",
]);

export const HEDGE_VAULT_EVENTS = parseAbi([
  "event Drawn(address indexed venue, uint256 amount, uint256 outstanding, uint256 drawnToday)",
  "event Repaid(address indexed from, uint256 amount, uint256 principal, uint256 profit)",
  "event LossRecorded(uint256 amount, bytes32 indexed ref, uint256 outstanding)",
  "event VenueSet(address indexed venue, bool allowed)",
  "event CapsSet(uint16 maxOutstandingBps, uint16 dailyDrawBps)",
  "event DrawsPausedSet(bool paused, address indexed by)",
]);

export const LOCK_MANAGER_ABI = parseAbi([
  "struct Lock { address customer; address receiver; bytes32 pairId; uint8 side; uint8 status; uint64 createdAt; uint64 maturity; address deliverToken; address receiveToken; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 usdcNotional; uint256 deposit; uint256 reserve; bytes32 partnerId; }",
  "function getLock(uint256 lockId) view returns (Lock)",
  "function nextLockId() view returns (uint256)",
  "function escrow() view returns (address)",
  "function params() view returns (uint64 minTenor, uint64 maxTenor, uint16 minDepositBps, uint16 maxDepositBps, uint16 reserveBps, uint16 maxFeeBps, uint16 maxQuoteDeviationBps, uint16 maxMarkupBps)",
]);

export const ORACLE_ADAPTER_ABI = parseAbi([
  "struct Source { address feed; bool invert; uint32 maxStaleness; }",
  "struct PairOracle { Source primary; Source secondary; uint16 maxDeviationBps; }",
  "function pairOracle(bytes32 pairId) view returns (PairOracle)",
]);

export const RISK_MANAGER_ABI = parseAbi([
  "function limits() view returns (uint256 maxPerLock, uint256 maxPerCustomer, uint256 maxNetPerPair, uint16 maxUtilisationBps)",
  "function netExposure(bytes32 pairId) view returns (int256)",
  "function customerExposure(address customer) view returns (uint256)",
  "function paused() view returns (bool)",
  "function pause()",
]);

export const HEDGE_VAULT_ABI = parseAbi([
  "function draw(address venue, uint256 amount)",
  "function repay(uint256 amount)",
  "function drawableNow() view returns (uint256)",
  "function outstanding() view returns (uint256)",
  "function isVenue(address venue) view returns (bool)",
]);

export const ESCROW_ABI = parseAbi(["function totalHeld() view returns (uint256)"]);

export const ERC20_ABI = parseAbi([
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
]);

export const POOL_ABI = parseAbi([
  "function totalAssets() view returns (uint256)",
  "function utilisationBps() view returns (uint256)",
  "function reservedAssets() view returns (uint256)",
  "function hedgeOutstanding() view returns (uint256)",
  "function withdrawalNotice() view returns (uint64)",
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
  /** Window locks (2026-12-04), where deployed. */
  WindowLockManager?: Address;
}

export function chainAddresses(contracts: Record<string, string>): ChainAddresses {
  const need = ["LockManager", "RiskManager", "CertaPool"] as const;
  for (const n of need) if (!contracts[n]) throw new Error(`${n} address missing from config`);
  return {
    LockManager: contracts.LockManager as Address,
    RiskManager: contracts.RiskManager as Address,
    CertaPool: contracts.CertaPool as Address,
    ...(contracts.WindowLockManager
      ? { WindowLockManager: contracts.WindowLockManager as Address }
      : {}),
  };
}

export function publicClient(rpcUrl: string): PublicClient {
  return createPublicClient({ transport: http(rpcUrl) });
}

/** Reads every lock straight from LockManager, in batches. */
/** `{ blockNumber }` for a read at a fixed block, or nothing for the latest block. */
function atBlock(at: bigint | undefined): { blockNumber?: bigint } {
  return at === undefined ? {} : { blockNumber: at };
}

export class OnchainState implements ChainState, PoolReader {
  constructor(
    private readonly client: PublicClient,
    private readonly a: ChainAddresses,
    private readonly chainId: number,
    private readonly batch = 25,
  ) {}

  /** The manager that holds `id`: WindowLockManager above its id offset. */
  #managerOf(id: bigint): Address {
    if (!isWindowLockId(id)) return this.a.LockManager;
    if (!this.a.WindowLockManager)
      throw new Error(`Lock ${id} is a window lock: no WindowLockManager`);
    return this.a.WindowLockManager;
  }

  async getLock(id: bigint, at?: bigint): Promise<OnchainLock> {
    return (await this.client.readContract({
      address: this.#managerOf(id),
      abi: LOCK_MANAGER_ABI,
      functionName: "getLock",
      args: [id],
      ...atBlock(at),
    })) as OnchainLock;
  }

  /** Every lock of LockManager and, where deployed, WindowLockManager (the remainders). */
  async locks(at?: bigint): Promise<ChainLock[]> {
    const out = await this.#locksOf(this.a.LockManager, 1n, at);
    if (this.a.WindowLockManager) {
      out.push(...(await this.#locksOf(this.a.WindowLockManager, WINDOW_LOCK_ID_OFFSET + 1n, at)));
    }
    return out;
  }

  async #locksOf(manager: Address, first: bigint, at?: bigint): Promise<ChainLock[]> {
    const next = await this.client.readContract({
      address: manager,
      abi: LOCK_MANAGER_ABI,
      functionName: "nextLockId",
      ...atBlock(at),
    });
    const out: ChainLock[] = [];
    for (let start = first; start < next; start += BigInt(this.batch)) {
      const ids: bigint[] = [];
      for (let id = start; id < next && id < start + BigInt(this.batch); id++) ids.push(id);
      const locks = await Promise.all(ids.map((id) => this.getLock(id, at)));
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
          reserve: l.reserve,
          deposit: l.deposit,
          rate: l.rate,
          maturity: new Date(Number(l.maturity) * 1000),
          customer: l.customer,
          receiver: l.receiver,
        });
      });
    }
    return out;
  }

  async netExposure(pair: Pair, at?: bigint): Promise<bigint> {
    return this.client.readContract({
      address: this.a.RiskManager,
      abi: RISK_MANAGER_ABI,
      functionName: "netExposure",
      args: [pairIdOf(pair)],
      ...atBlock(at),
    });
  }

  #escrow: Promise<Address> | undefined;

  /** CollateralEscrow, as LockManager names it (immutable, read once). */
  #escrowAddress(): Promise<Address> {
    this.#escrow ??= this.client
      .readContract({ address: this.a.LockManager, abi: LOCK_MANAGER_ABI, functionName: "escrow" })
      .catch((err: unknown) => {
        this.#escrow = undefined;
        throw err;
      });
    return this.#escrow;
  }

  async escrowHeld(at?: bigint): Promise<bigint> {
    return this.client.readContract({
      address: await this.#escrowAddress(),
      abi: ESCROW_ABI,
      functionName: "totalHeld",
      ...atBlock(at),
    });
  }

  async customerExposure(customer: string, at?: bigint): Promise<bigint> {
    return this.client.readContract({
      address: this.a.RiskManager,
      abi: RISK_MANAGER_ABI,
      functionName: "customerExposure",
      args: [customer as Address],
      ...atBlock(at),
    });
  }

  async reservedAssets(at?: bigint): Promise<bigint> {
    return this.client.readContract({
      address: this.a.CertaPool,
      abi: POOL_ABI,
      functionName: "reservedAssets",
      ...atBlock(at),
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
 * The deployed contracts' limits and parameters that `@certa/config` repeats, for the
 * config-vs-chain check. OracleAdapter is optional: without it the feed staleness is skipped.
 */
export class OnchainParams implements ChainParamsReader {
  constructor(
    private readonly client: PublicClient,
    private readonly a: ChainAddresses & { OracleAdapter?: Address },
    private readonly pairs: readonly Pair[],
  ) {}

  async read(): Promise<ChainParams> {
    const [limits, notice, params, oracles] = await Promise.all([
      this.client.readContract({
        address: this.a.RiskManager,
        abi: RISK_MANAGER_ABI,
        functionName: "limits",
      }),
      this.client.readContract({
        address: this.a.CertaPool,
        abi: POOL_ABI,
        functionName: "withdrawalNotice",
      }),
      this.client.readContract({
        address: this.a.LockManager,
        abi: LOCK_MANAGER_ABI,
        functionName: "params",
      }),
      this.a.OracleAdapter ? this.#oracles(this.a.OracleAdapter) : Promise.resolve(null),
    ]);
    const [maxPerLock, maxPerCustomer, maxNetPerPair, maxUtilisationBps] = limits;
    return {
      limits: { maxPerLock, maxPerCustomer, maxNetPerPair, maxUtilisationBps },
      withdrawalNoticeSeconds: notice,
      reserveBps: params[4],
      oracles,
    };
  }

  #oracles(address: Address): Promise<NonNullable<ChainParams["oracles"]>> {
    return Promise.all(
      this.pairs.map(async (pair) => {
        const o = await this.client.readContract({
          address,
          abi: ORACLE_ADAPTER_ABI,
          functionName: "pairOracle",
          args: [pairIdOf(pair)],
        });
        return {
          pair,
          primaryMaxStaleness: o.primary.maxStaleness,
          secondaryMaxStaleness: o.secondary.maxStaleness,
        };
      }),
    );
  }
}

/** What every engine transaction needs: who signs, on which chain, and Arc's fee floor. */
export interface TxSigner {
  client: PublicClient;
  account: Account;
  chain: Chain;
  rpcUrl: string;
  /** Arc drops transactions whose maxFeePerGas is under its minimum (20 gwei). */
  minMaxFeePerGas: bigint;
}

/**
 * Send one contract call and wait for it. Throws if it reverted, so a caller never books a
 * transfer that did not happen.
 */
export async function sendTx(
  s: TxSigner,
  call: { address: Address; abi: Abi; functionName: string; args: readonly unknown[] },
): Promise<Hex> {
  const wallet = createWalletClient({
    account: s.account,
    chain: s.chain,
    transport: http(s.rpcUrl),
  });
  const fees = await s.client.estimateFeesPerGas().catch(() => null);
  // Twice the minimum, so a base-fee rise between estimate and inclusion cannot drop it.
  const floor = s.minMaxFeePerGas * 2n;
  const maxFeePerGas = fees && fees.maxFeePerGas > floor ? fees.maxFeePerGas : floor;
  const hash = await wallet.writeContract({
    ...call,
    maxFeePerGas,
    maxPriorityFeePerGas: fees?.maxPriorityFeePerGas ?? 1_000_000_000n,
  } as Parameters<typeof wallet.writeContract>[0]);
  const receipt = await s.client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`${call.functionName} transaction ${hash} reverted`);
  }
  return hash;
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
    return sendTx(
      {
        client: this.client,
        account: this.account,
        chain: this.chain,
        rpcUrl: this.rpcUrl,
        minMaxFeePerGas: this.minMaxFeePerGas,
      },
      { address: this.riskManager, abi: RISK_MANAGER_ABI, functionName: "pause", args: [] },
    );
  }
}

/** The HedgeVault calls the margin manager needs (see VaultMarginSource in margin.ts). */
export interface HedgeVaultPort {
  /** What HEDGER could draw now: caps, the draw pause and pool liquidity. */
  drawableNow(): Promise<bigint>;
  /** Pool money out at venues (CertaPool.hedgeOutstanding). */
  outstanding(): Promise<bigint>;
  /** HEDGER draws `amount` to an allowlisted venue deposit address. */
  draw(to: Address, amount: bigint): Promise<Hex>;
  /** The hedge wallet returns `amount` to the pool (approving the vault first if needed). */
  repay(amount: bigint): Promise<Hex>;
}

/**
 * HedgeVault on-chain. Draws are signed by a HEDGER key; repayments by the hedge wallet, which
 * is where venue withdrawals land. On testnet with mock venues the hedge wallet is also the
 * allowlisted "venue" deposit address, so drawn USDC really leaves the pool and really comes
 * back.
 */
export class OnchainHedgeVault implements HedgeVaultPort {
  constructor(
    private readonly vault: Address,
    private readonly usdc: Address,
    private readonly hedger: TxSigner,
    private readonly wallet: TxSigner,
  ) {}

  drawableNow() {
    return this.hedger.client.readContract({
      address: this.vault,
      abi: HEDGE_VAULT_ABI,
      functionName: "drawableNow",
    });
  }

  outstanding() {
    return this.hedger.client.readContract({
      address: this.vault,
      abi: HEDGE_VAULT_ABI,
      functionName: "outstanding",
    });
  }

  draw(to: Address, amount: bigint) {
    return sendTx(this.hedger, {
      address: this.vault,
      abi: HEDGE_VAULT_ABI,
      functionName: "draw",
      args: [to, amount],
    });
  }

  async repay(amount: bigint) {
    const allowance = await this.wallet.client.readContract({
      address: this.usdc,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [this.wallet.account.address, this.vault],
    });
    if (allowance < amount) {
      await sendTx(this.wallet, {
        address: this.usdc,
        abi: ERC20_ABI,
        functionName: "approve",
        args: [this.vault, amount],
      });
    }
    return sendTx(this.wallet, {
      address: this.vault,
      abi: HEDGE_VAULT_ABI,
      functionName: "repay",
      args: [amount],
    });
  }
}

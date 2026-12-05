/**
 * Arc testnet as the metrics see it: the sandbox deployment's addresses (from @certa/config),
 * read clients, a wallet that signs from a key in the environment, ABIs and explorer links.
 */
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  encodeFunctionData,
  http,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadConfig, type CertaConfig } from "@certa/config";
import { opt } from "./env.js";

export const ERC20_ABI = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

export const SETTLEMENT_ABI = parseAbi([
  "function floatAvailable(address token) view returns (uint256)",
  "function totalClaimable(address token) view returns (uint256)",
  "function claimable(address token, address account) view returns (uint256)",
  "function claim(address token)",
  "function defaultableAt(uint256 lockId) view returns (uint256)",
  "event LockSettled(uint256 indexed lockId, address indexed receiver, address receiveToken, uint256 receiveAmount, uint256 delivered)",
  "event LockDefaulted(uint256 indexed lockId, uint256 depositSeized)",
  "event PayoutOwed(uint256 indexed lockId, address indexed receiver, address token, uint256 amount)",
]);

export const LOCK_MANAGER_ABI = parseAbi([
  "function params() view returns (uint64 minTenor, uint64 maxTenor, uint16 minDepositBps, uint16 maxDepositBps, uint16 reserveBps, uint16 maxFeeBps, uint16 maxQuoteDeviationBps, uint16 maxMarkupBps)",
  "event LockCancelled(uint256 indexed lockId, uint256 cost, uint256 refunded)",
  "event LockClosed(uint256 indexed lockId, uint8 status)",
]);

export const POOL_ABI = parseAbi([
  "function totalAssets() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function reservedAssets() view returns (uint256)",
  "function utilisationBps() view returns (uint256)",
  "function withdrawalNotice() view returns (uint64)",
  "function balanceOf(address account) view returns (uint256)",
  "function convertToShares(uint256 assets) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function previewDeposit(uint256 assets) view returns (uint256)",
  "function previewRedeem(uint256 shares) view returns (uint256)",
  "function nextRequestId() view returns (uint256)",
  "function requests(uint256 id) view returns (address owner, address receiver, uint256 shares, uint256 assetsAtRequest, uint64 claimableAt, bool open)",
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "function requestRedeem(uint256 shares, address receiver) returns (uint256)",
  "function claim(uint256 requestId, uint256 shares) returns (uint256)",
  "event WithdrawalClaimed(uint256 indexed requestId, address indexed receiver, uint256 shares, uint256 assets)",
  "error NoticeNotElapsed(uint64 claimableAt)",
  "error InsufficientFreeAssets(uint256 needed, uint256 free)",
  "error UtilisationCapReached(uint256 assets, uint256 claimable)",
]);

export const RISK_ABI = parseAbi([
  "function paused() view returns (bool)",
  "function pause()",
  "function unpause()",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function limits() view returns (uint256 maxPerLock, uint256 maxPerCustomer, uint256 maxNetPerPair, uint16 maxUtilisationBps)",
]);

/** The sandbox deployment on Arc testnet (CERTA_RPC_URL overrides the RPC). */
export function sandboxConfig(): CertaConfig {
  return loadConfig(
    {
      CERTA_ENV: "sandbox",
      CERTA_DEPLOYMENT: "sandbox",
      DATABASE_URL: "postgresql://unused",
      REDIS_URL: "redis://unused",
      ...(opt("CERTA_RPC_URL") ? { CERTA_RPC_URL: opt("CERTA_RPC_URL") } : {}),
    },
    { localDeploymentsFile: null },
  );
}

export interface Chain {
  config: CertaConfig;
  client: PublicClient;
  addr: {
    usdc: Address;
    eurc: Address;
    lockManager: Address;
    settlement: Address;
    pool: Address;
    escrow: Address;
    risk: Address;
  };
  explorer: string;
  tx(hash: string): string;
  address(a: string): string;
  balance(token: Address, who: Address): Promise<bigint>;
}

/** Retries for Arc's public RPC: 6 more tries, 0.25 s, 0.5 s, 1 s, … 8 s apart (16 s in all). */
const RPC_PATIENCE = {
  retryCount: 6,
  retryDelay: 250,
} as const;

export function arc(config: CertaConfig = sandboxConfig()): Chain {
  const c = config.contracts;
  const need = (name: string) => {
    const a = c[name];
    if (!a) throw new Error(`The sandbox deployment has no ${name} address.`);
    return a as Address;
  };
  // Arc's public RPC rate-limits by IP in bursts: wait it out (16 s at most) rather than
  // stop a 100-lock run on one refused read. Receipt timings start after signing, so a wait
  // here can only make a figure worse, never better.
  const client = createPublicClient({
    transport: http(config.chain.rpcUrl, RPC_PATIENCE),
  }) as PublicClient;
  const explorer = (opt("METRICS_EXPLORER_URL") ?? config.chain.explorerUrl ?? "").replace(
    /\/+$/,
    "",
  );
  return {
    config,
    client,
    addr: {
      usdc: config.tokens.USDC.address as Address,
      eurc: config.tokens.EURC!.address as Address,
      lockManager: need("LockManager"),
      settlement: need("Settlement"),
      pool: need("CertaPool"),
      escrow: need("CollateralEscrow"),
      risk: need("RiskManager"),
    },
    explorer,
    tx: (h) => `${explorer}/tx/${h}`,
    address: (a) => `${explorer}/address/${a}`,
    balance: (token, who) =>
      client.readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [who],
      }),
  };
}

export interface Sent {
  hash: Hex;
  receipt: TransactionReceipt;
  /** From just before the transaction was sent to its receipt, milliseconds. */
  receiptMs: number;
  submittedAt: number;
}

/** A wallet that signs from a private key and waits for each receipt. */
export class Wallet {
  readonly address: Address;
  private readonly wallet;
  constructor(
    readonly chain: Chain,
    key: Hex,
  ) {
    const account = privateKeyToAccount(key);
    this.address = account.address;
    this.wallet = createWalletClient({
      account,
      chain: defineChain({
        id: chain.config.chain.id,
        name: chain.config.chain.name,
        nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
        rpcUrls: { default: { http: [chain.config.chain.rpcUrl] } },
      }),
      transport: http(chain.config.chain.rpcUrl, RPC_PATIENCE),
    });
  }

  /** Send `data` to `to`; throws if it reverts. Fees as the services send (twice Arc's floor). */
  async send(to: Address, data: Hex): Promise<Sent> {
    const fees = await this.chain.client.estimateFeesPerGas().catch(() => null);
    const floor = BigInt(this.chain.config.chain.minMaxFeePerGasWei) * 2n;
    const maxFeePerGas = fees && fees.maxFeePerGas > floor ? fees.maxFeePerGas : floor;
    // Nonce, gas and chain id are fetched and the transaction signed before the clock starts:
    // the figure is the chain's (submit → receipt), not this machine's round trips to the RPC.
    const request = await this.wallet.prepareTransactionRequest({
      to,
      data,
      maxFeePerGas,
      maxPriorityFeePerGas: fees?.maxPriorityFeePerGas ?? 1_000_000_000n,
    });
    const serializedTransaction = await this.wallet.signTransaction(request);
    const submittedAt = Date.now();
    const t0 = performance.now();
    const hash = await this.wallet.sendRawTransaction({ serializedTransaction });
    const receipt = await this.chain.client.waitForTransactionReceipt({
      hash,
      pollingInterval: 250,
    });
    const receiptMs = performance.now() - t0;
    if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
    return { hash, receipt, receiptMs, submittedAt };
  }

  approve(token: Address, spender: Address, amount: bigint): Promise<Sent> {
    return this.send(
      token,
      encodeFunctionData({ abi: ERC20_ABI, functionName: "approve", args: [spender, amount] }),
    );
  }

  /** Approve `spender` for `want` when the allowance is below `atLeast`. */
  async ensureAllowance(token: Address, spender: Address, atLeast: bigint, want: bigint) {
    const have = await this.chain.client.readContract({
      address: token,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [this.address, spender],
    });
    return have >= atLeast ? null : this.approve(token, spender, want);
  }
}

/** Every log of `abi` in a receipt from `address`, decoded; others are skipped. */
export function eventsIn<const A extends Abi>(receipt: { logs: Log[] }, abi: A, address?: Address) {
  const out: Array<{ eventName: string; args: Record<string, unknown>; address: Address }> = [];
  for (const l of receipt.logs) {
    if (address && l.address.toLowerCase() !== address.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi, data: l.data, topics: l.topics });
      out.push({
        eventName: ev.eventName as string,
        args: ev.args as unknown as Record<string, unknown>,
        address: l.address,
      });
    } catch {
      // Not one of this ABI's events.
    }
  }
  return out;
}

/** ERC-20 transfers of `token` in a receipt. */
export function transfersIn(receipt: { logs: Log[] }, token: Address) {
  return eventsIn(receipt, ERC20_ABI, token)
    .filter((e) => e.eventName === "Transfer")
    .map((e) => ({
      from: (e.args.from as string).toLowerCase(),
      to: (e.args.to as string).toLowerCase(),
      value: e.args.value as bigint,
    }));
}

/** The sum of `token` moved from `from` to `to` in a receipt. */
export function moved(receipt: { logs: Log[] }, token: Address, from: string, to: string) {
  return transfersIn(receipt, token)
    .filter((t) => t.from === from.toLowerCase() && t.to === to.toLowerCase())
    .reduce((s, t) => s + t.value, 0n);
}

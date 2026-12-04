/**
 * The keeper's chain: LockManager reads and Settlement calls, as KEEPER and COMPLIANCE. Window
 * locks (ids above WINDOW_LOCK_ID_OFFSET, 2026-12-04) settle and default through
 * WindowSettlement: their remainder, after drawdowns.
 */
import {
  BaseError,
  ContractFunctionRevertedError,
  defineChain,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { isWindowLockId, publicClient, sendTx, type TxSigner } from "@certa/hedging";
import type { CertaConfig } from "@certa/config";
import type { FeedChain, KeeperChain } from "./jobs.js";
import type { PayoutChain } from "./payouts.js";

const LOCK_MANAGER_ABI = [
  {
    type: "function",
    name: "quoteNonceUsed",
    stateMutability: "view",
    inputs: [{ name: "nonce", type: "uint256" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "setKyb",
    stateMutability: "nonpayable",
    inputs: [
      { name: "accounts", type: "address[]" },
      { name: "approved", type: "bool" },
    ],
    outputs: [],
  },
] as const;

const SETTLEMENT_ABI = [
  {
    type: "function",
    name: "settle",
    stateMutability: "nonpayable",
    inputs: [{ name: "lockId", type: "uint256" }],
    outputs: [],
  },
  {
    type: "function",
    name: "settleDefault",
    stateMutability: "nonpayable",
    inputs: [{ name: "lockId", type: "uint256" }],
    outputs: [],
  },
  {
    type: "function",
    name: "defaultableAt",
    stateMutability: "view",
    inputs: [{ name: "lockId", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

const PUSHED_FEED_ABI = [
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
  {
    type: "function",
    name: "push",
    stateMutability: "nonpayable",
    inputs: [{ name: "answer", type: "int256" }],
    outputs: [],
  },
] as const;

function signerFor(config: CertaConfig, key: Hex): TxSigner {
  return {
    client: publicClient(config.chain.rpcUrl),
    account: privateKeyToAccount(key),
    chain: defineChain({
      id: config.chain.id,
      name: config.chain.name,
      nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
      rpcUrls: { default: { http: [config.chain.rpcUrl] } },
    }),
    rpcUrl: config.chain.rpcUrl,
    minMaxFeePerGas: BigInt(config.chain.minMaxFeePerGasWei),
  };
}

/** Settlement calls as KEEPER, LockManager reads. Null until the contracts are deployed. */
export function keeperChain(config: CertaConfig, keeperKey: Hex): KeeperChain | null {
  const lockManager = config.contracts.LockManager as Address | undefined;
  const regular = config.contracts.Settlement as Address | undefined;
  if (!lockManager || !regular) return null;
  const windowLockManager = config.contracts.WindowLockManager as Address | undefined;
  const windowSettlement = config.contracts.WindowSettlement as Address | undefined;
  /** The Settlement that holds `lockId`. */
  const settlementOf = (lockId: bigint): Address => {
    if (!isWindowLockId(lockId)) return regular;
    if (!windowSettlement) throw new Error(`Lock ${lockId} is a window lock: no WindowSettlement`);
    return windowSettlement;
  };
  const nonceUsed = (manager: Address, nonce: bigint) =>
    s.client.readContract({
      address: manager,
      abi: LOCK_MANAGER_ABI,
      functionName: "quoteNonceUsed",
      args: [nonce],
    });
  const s = signerFor(config, keeperKey);
  return {
    chainId: config.chain.id,
    // A quote is used once either manager has taken it (each has its own nonce space).
    quoteNonceUsed: async (nonce) =>
      (await nonceUsed(lockManager, nonce)) ||
      (windowLockManager ? await nonceUsed(windowLockManager, nonce) : false),
    async trySettle(lockId) {
      const settlement = settlementOf(lockId);
      try {
        await s.client.simulateContract({
          account: s.account,
          address: settlement,
          abi: SETTLEMENT_ABI,
          functionName: "settle",
          args: [lockId],
        });
      } catch (e) {
        return { refused: revertReason(e) };
      }
      return {
        sent: await sendTx(s, {
          address: settlement,
          abi: SETTLEMENT_ABI,
          functionName: "settle",
          args: [lockId],
        }),
      };
    },
    async defaultableAt(lockId) {
      const at = await s.client.readContract({
        address: settlementOf(lockId),
        abi: SETTLEMENT_ABI,
        functionName: "defaultableAt",
        args: [lockId],
      });
      return Number(at);
    },
    settleDefault: (lockId) =>
      sendTx(s, {
        address: settlementOf(lockId),
        abi: SETTLEMENT_ABI,
        functionName: "settleDefault",
        args: [lockId],
      }),
    async chainTime() {
      return Number((await s.client.getBlock()).timestamp);
    },
  };
}

/**
 * The two stand-in PushedPriceFeeds (PriceFeedPrimary, PriceFeedSecondary), pushed as FEEDER.
 * Null until both are deployed.
 */
export function feedChain(config: CertaConfig, feederKey: Hex): FeedChain | null {
  const feeds = {
    PriceFeedPrimary: config.contracts.PriceFeedPrimary as Address | undefined,
    PriceFeedSecondary: config.contracts.PriceFeedSecondary as Address | undefined,
  };
  if (!feeds.PriceFeedPrimary || !feeds.PriceFeedSecondary) return null;
  const s = signerFor(config, feederKey);
  const addressOf = (feed: string) => {
    const a = feeds[feed as keyof typeof feeds];
    if (!a) throw new Error(`Unknown stand-in feed ${feed}.`);
    return a;
  };
  return {
    latest: () =>
      Promise.all(
        Object.entries(feeds).map(async ([feed, address]) => {
          const [, answer, , updatedAt] = await s.client.readContract({
            address: address!,
            abi: PUSHED_FEED_ABI,
            functionName: "latestRoundData",
          });
          return { feed, answer, updatedAt: Number(updatedAt) };
        }),
      ),
    push: (feed, answer) =>
      sendTx(s, {
        address: addressOf(feed),
        abi: PUSHED_FEED_ABI,
        functionName: "push",
        args: [answer],
      }),
    async chainTime() {
      return Number((await s.client.getBlock()).timestamp);
    },
  };
}

const PULL_PAYER_ABI = [
  {
    type: "function",
    name: "claimable",
    stateMutability: "view",
    inputs: [
      { name: "token", type: "address" },
      { name: "account", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "claim",
    stateMutability: "nonpayable",
    inputs: [{ name: "token", type: "address" }],
    outputs: [],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

/**
 * Settlement's owed payouts, claimed from the receiver's own (managed) wallet. Null until
 * Settlement is deployed.
 */
export function payoutChain(
  config: CertaConfig,
  contract: "Settlement" | "WindowSettlement" = "Settlement",
): PayoutChain | null {
  const settlement = config.contracts[contract] as Address | undefined;
  if (!settlement) return null;
  const client = publicClient(config.chain.rpcUrl);
  return {
    chainId: config.chain.id,
    contract,
    claimable: (token, account) =>
      client.readContract({
        address: settlement,
        abi: PULL_PAYER_ABI,
        functionName: "claimable",
        args: [token, account],
      }),
    held: (token) =>
      client.readContract({
        address: token,
        abi: PULL_PAYER_ABI,
        functionName: "balanceOf",
        args: [settlement],
      }),
    claim: (key, token) =>
      sendTx(signerFor(config, key), {
        address: settlement,
        abi: PULL_PAYER_ABI,
        functionName: "claim",
        args: [token],
      }),
  };
}

/** LockManager.setKyb(addresses, true) as COMPLIANCE, for the KYB job. */
export function kybApprover(
  config: CertaConfig,
  complianceKey: Hex,
): ((addresses: string[]) => Promise<string>) | null {
  const lockManager = config.contracts.LockManager as Address | undefined;
  if (!lockManager) return null;
  const s = signerFor(config, complianceKey);
  return (addresses) =>
    sendTx(s, {
      address: lockManager,
      abi: LOCK_MANAGER_ABI,
      functionName: "setKyb",
      args: [addresses as Address[], true],
    });
}

function revertReason(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError) {
      return r.data?.errorName ?? r.reason ?? r.shortMessage;
    }
    return e.shortMessage;
  }
  return String(e);
}

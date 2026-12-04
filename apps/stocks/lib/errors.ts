/**
 * Turn a wallet or contract error into one plain sentence. Custom errors are decoded by viem
 * from the Stock Locks ABIs; anything unknown falls back to viem's short message.
 */
import { erc20Abi, stockLockManagerAbi } from "@certa/stock-locks";
import {
  BaseError,
  decodeErrorResult,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  UserRejectedRequestError,
  hexToString,
  type Hex,
} from "viem";

const when = (s: unknown) =>
  typeof s === "bigint"
    ? new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      }).format(new Date(Number(s) * 1000)) + " UTC"
    : "later";

export function explainRevert(name: string, args: readonly unknown[] = []): string {
  switch (name) {
    case "QuoteExpired":
      return "The quote expired (they last two minutes). Get a new one.";
    case "NotKybApproved":
      return "That wallet is not approved for Stock Locks yet: it gets approved with its first quote. Locks only move between approved wallets.";
    case "NonceUsed":
      return "This quote was already used. Get a new one.";
    case "InvalidSignature":
      return "The quote's signature is not from the demo's pricer.";
    case "InvalidTenor":
      return "The date is outside 1–365 days. Pick another.";
    case "DepositOutOfBounds":
    case "FeeTooHigh":
    case "MarkupTooHigh":
    case "InvalidStrikes":
    case "InvalidEventTime":
      return "The quote's terms are outside the contract's bounds. Get a new quote.";
    case "StrikeOffOracle":
      return "The price moved since the quote. Get a new one.";
    case "StalePrice":
      return "The stock's NAV feed is too old (the market has been closed a long time). Locks are paused.";
    case "OraclePaused":
      return "This stock's oracle is paused for a corporate action. Try again once it resumes.";
    case "NotFirstRoundAtMaturity":
      return "That is not the first price published at maturity. Refresh and settle again.";
    case "InvalidPrice":
    case "UnknownStock":
    case "StockDisabled":
      return "No usable price for this stock on-chain yet.";
    case "NotHolderOrKeeper":
      return "Only the lock's current holder can settle it.";
    case "DepositCoversLoss":
      return "The deposit covers this loss: settle the lock instead.";
    case "GraceNotElapsed":
      return `The holder has until ${when(args[0])} to settle.`;
    case "NewLocksPaused":
    case "PairIsPaused":
      return "New locks are paused.";
    case "LimitExceeded":
      return `That is over a risk limit (${typeof args[0] === "string" ? hexToString(args[0] as Hex, { size: 32 }).replace(/\0/g, "") : "limit"}). Try a smaller amount.`;
    case "ReserveTooSmall":
      return "That amount is too small to lock.";
    case "NotMatured":
      return `The lock matures ${when(args[0])}. Use Time travel first.`;
    case "LockNotActive":
      return "This lock is already settled or closed.";
    case "NotCustomer":
      return "The quote was made for another wallet. Get a new one.";
    case "ClaimNotYetFunded":
      return "The settlement float is being refilled. Claim again shortly.";
    case "FaucetCoolingDown":
      return `You have had today's test tokens. More from ${when(args[0])}.`;
    case "ERC20InsufficientBalance":
      return "Not enough tokens for this step. Use Get test tokens.";
    case "ERC20InsufficientAllowance":
      return "The token approval is too small. Try again.";
    case "AccessControlUnauthorizedAccount":
      return "The demo's operator key lacks a role on this deployment.";
    default:
      return `The contract refused: ${name}.`;
  }
}

const REVERT_ABI = [...stockLockManagerAbi, ...erc20Abi];

/** Decode raw revert data (from eth_call or eth_estimateGas) into a plain sentence. */
export function decodeRevert(err: unknown): string | null {
  if (!(err instanceof BaseError)) return null;
  const withData = err.walk((e) => {
    const data = (e as { data?: unknown }).data;
    return typeof data === "string" && data.startsWith("0x") && data.length >= 10;
  }) as { data?: Hex } | null;
  if (!withData?.data) return null;
  try {
    const d = decodeErrorResult({ abi: REVERT_ABI, data: withData.data });
    return explainRevert(d.errorName, d.args ?? []);
  } catch {
    return null;
  }
}

export function explainError(err: unknown): string {
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) {
      return "You cancelled in your wallet.";
    }
    if (err.walk((e) => e instanceof InsufficientFundsError)) {
      return "Your wallet needs a little Base Sepolia ETH for gas (or sign in with Base Account for sponsored gas).";
    }
    const reverted = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError && reverted.data?.errorName) {
      return explainRevert(reverted.data.errorName, reverted.data.args ?? []);
    }
    return decodeRevert(err) ?? err.shortMessage;
  }
  return err instanceof Error ? err.message : "Something went wrong.";
}

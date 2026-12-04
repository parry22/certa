/**
 * Turn a wallet or contract error into one plain sentence for the person using the pool.
 * Custom errors are decoded by viem from the ABIs in ./abi; anything unknown falls back to
 * viem's short message.
 */
import { formatMoney, money } from "@certa/money";
import {
  BaseError,
  ChainMismatchError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  UserRejectedRequestError,
} from "viem";

const usd = (minor: unknown) =>
  typeof minor === "bigint" ? formatMoney(money(minor, "USDC")) : "an amount";

const dateOf = (seconds: unknown) =>
  typeof seconds === "bigint"
    ? new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(Number(seconds) * 1000),
      )
    : "the end of the notice period";

/** Plain words for each custom error the pool, USDC or OpenZeppelin can raise. */
export function explainRevert(name: string, args: readonly unknown[] = []): string {
  switch (name) {
    case "UseRequestRedeem":
      return "Withdrawals go through a request and a notice period. Use Request withdrawal.";
    case "ZeroShares":
      return "Enter an amount above zero.";
    case "ZeroReceiver":
      return "The withdrawal needs an address to pay.";
    case "NotRequestOwner":
      return "Only the wallet that made this request can claim or cancel it.";
    case "RequestNotOpen":
      return "This request has already been claimed or cancelled.";
    case "NoticeNotElapsed":
      return `The notice period has not ended yet. You can claim from ${dateOf(args[0])}.`;
    case "InsufficientFreeAssets":
      return `The pool holds only ${usd(args[1])} of USDC not backing open locks, less than the ${usd(args[0])} this claim pays. Claim part now, or wait for locks to settle.`;
    case "UtilisationCapReached":
      return `Paying ${usd(args[0])} would push pool utilisation over its cap. Up to ${usd(args[1])} can leave now; claim part, or wait for locks to settle.`;
    case "ClaimExceedsRequest":
      return "That is more than this request holds.";
    case "ReserveExceedsAssets":
      return "The pool does not have enough capital for that.";
    case "ERC20InsufficientBalance":
      return "Your balance is too low for that amount.";
    case "ERC20InsufficientAllowance":
      return "The pool may not take that much of your USDC yet. Approve the amount first.";
    case "ERC4626ExceededMaxDeposit":
      return `The pool accepts at most ${usd(args[2])} from this address right now.`;
    case "ERC20InvalidReceiver":
    case "ERC20InvalidSender":
    case "ERC20InvalidSpender":
      return "The token refused that address.";
    case "SafeERC20FailedOperation":
      return "The USDC transfer failed.";
    default:
      return `The contract refused the transaction (${name}).`;
  }
}

/** One sentence describing why a wallet request or transaction failed. */
export function explainError(err: unknown, chainName = "Arc Testnet"): string {
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) {
      return "You declined the request in your wallet. Nothing was sent.";
    }
    const rejectedCode = err.walk(
      (e) => typeof e === "object" && e !== null && (e as { code?: unknown }).code === 4001,
    );
    if (rejectedCode) return "You declined the request in your wallet. Nothing was sent.";
    if (err.walk((e) => e instanceof ChainMismatchError)) {
      return `Your wallet is on another network. Switch to ${chainName} and try again.`;
    }
    if (err.walk((e) => e instanceof InsufficientFundsError)) {
      return "Your wallet does not hold enough USDC to pay for gas.";
    }
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      if (revert.data?.errorName) {
        return explainRevert(revert.data.errorName, revert.data.args ?? []);
      }
      if (revert.reason) return `The transaction would fail: ${revert.reason}.`;
      return "The transaction would fail. Check the amount and try again.";
    }
    return err.shortMessage || err.message;
  }
  if (typeof err === "object" && err !== null && (err as { code?: unknown }).code === 4001) {
    return "You declined the request in your wallet. Nothing was sent.";
  }
  return err instanceof Error ? err.message : "Something went wrong. Try again.";
}

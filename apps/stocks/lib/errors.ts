/**
 * Turn a wallet or contract error into one plain sentence. Custom errors are decoded by viem
 * from the ABIs in ./abi; anything unknown falls back to viem's short message.
 */
import {
  BaseError,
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
      return "This wallet is not approved yet. Get a quote first: it approves the wallet.";
    case "NonceUsed":
      return "This quote was already used. Get a new one.";
    case "InvalidSignature":
      return "The quote's signature is not from the demo's pricer.";
    case "InvalidTenor":
      return "The date is outside 1–365 days. Pick another.";
    case "DepositOutOfBounds":
    case "FeeTooHigh":
    case "AmountsDoNotMatchRate":
      return "The quote's terms are outside the contract's bounds. Get a new quote.";
    case "RateOffOracle":
      return "The price moved since the quote. Get a new one.";
    case "StalePrice":
      return "Pyth's price for this stock is out of date on-chain. Get a new quote to refresh it.";
    case "PricesDisagree":
      return "Pyth's spot and average prices disagree by more than 3% (a fast market). Try again shortly.";
    case "ConfidenceTooWide":
      return "Pyth is unsure of this stock's price right now (confidence over 1%). Try again shortly.";
    case "NonPositivePrice":
    case "InvalidPrice":
    case "PriceFeedNotFound":
      return "No usable Pyth price for this stock on-chain yet.";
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
    case "NotCustomerOrKeeper":
    case "NotCustomer":
      return "Only the wallet that made the lock can do this.";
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

export function explainError(err: unknown): string {
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) {
      return "You cancelled in your wallet.";
    }
    if (err.walk((e) => e instanceof InsufficientFundsError)) {
      return "Your wallet needs a little Base Sepolia ETH for gas.";
    }
    const reverted = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError && reverted.data?.errorName) {
      return explainRevert(reverted.data.errorName, reverted.data.args ?? []);
    }
    return err.shortMessage;
  }
  return err instanceof Error ? err.message : "Something went wrong.";
}

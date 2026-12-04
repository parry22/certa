import { keccak256, toHex, type Address, type Hex } from "viem";

/** EIP-712 shape of LockManager v1.1's Quote (contracts/src/libraries/Types.sol). */
export const QUOTE_TYPES = {
  Quote: [
    { name: "customer", type: "address" },
    { name: "receiver", type: "address" },
    { name: "pairId", type: "bytes32" },
    { name: "side", type: "uint8" },
    { name: "deliverAmount", type: "uint256" },
    { name: "receiveAmount", type: "uint256" },
    { name: "rate", type: "uint256" },
    { name: "fee", type: "uint256" },
    { name: "partnerMarkup", type: "uint256" },
    { name: "deposit", type: "uint256" },
    { name: "maturity", type: "uint64" },
    { name: "expiry", type: "uint64" },
    { name: "nonce", type: "uint256" },
    { name: "partnerId", type: "bytes32" },
  ],
} as const;

export interface QuoteMessage {
  customer: Address;
  receiver: Address;
  pairId: Hex;
  side: number; // 0 SELL_BASE, 1 BUY_BASE
  deliverAmount: bigint;
  receiveAmount: bigint;
  rate: bigint;
  fee: bigint;
  partnerMarkup: bigint;
  deposit: bigint;
  maturity: bigint;
  expiry: bigint;
  nonce: bigint;
  partnerId: Hex;
}

export function quoteDomain(chainId: number, lockManager: Address) {
  return {
    name: "Certa LockManager",
    version: "1",
    chainId,
    verifyingContract: lockManager,
  } as const;
}

/** keccak256 of the pair label, as the contracts key pairs ("USDC/EURC"). */
export function pairIdOf(pair: string): Hex {
  return keccak256(toHex(pair));
}

/** A partner label → bytes32 (keccak of the label; zero when absent), as FeeRouter keys partners. */
export function partnerIdOf(label: string | undefined): Hex {
  return label ? keccak256(toHex(label)) : `0x${"0".repeat(64)}`;
}

/**
 * EIP-712 shape of LockManager's CancelQuote (contracts/src/libraries/Types.sol), signed with
 * the same domain as a Quote (`quoteDomain`). Field order and types match CANCEL_TYPEHASH:
 * "CancelQuote(uint256 lockId,uint256 cost,uint64 expiry,uint256 nonce)".
 */
export const CANCEL_QUOTE_TYPES = {
  CancelQuote: [
    { name: "lockId", type: "uint256" },
    { name: "cost", type: "uint256" },
    { name: "expiry", type: "uint64" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

export interface CancelQuoteMessage {
  /** The on-chain lock id. */
  lockId: bigint;
  /** USDC minor units; the deposit pays first, LockManager pulls any excess from the customer. */
  cost: bigint;
  /** Unix seconds; LockManager refuses it after this. */
  expiry: bigint;
  nonce: bigint;
}

/**
 * EIP-712 shape of WindowLockManager's WindowQuote (contracts/src/libraries/WindowTypes.sol,
 * 2026-12-04): a Quote plus `windowStart`, in the order of WINDOW_QUOTE_TYPEHASH.
 */
export const WINDOW_QUOTE_TYPES = {
  WindowQuote: [
    { name: "customer", type: "address" },
    { name: "receiver", type: "address" },
    { name: "pairId", type: "bytes32" },
    { name: "side", type: "uint8" },
    { name: "deliverAmount", type: "uint256" },
    { name: "receiveAmount", type: "uint256" },
    { name: "rate", type: "uint256" },
    { name: "fee", type: "uint256" },
    { name: "partnerMarkup", type: "uint256" },
    { name: "deposit", type: "uint256" },
    { name: "windowStart", type: "uint64" },
    { name: "maturity", type: "uint64" },
    { name: "expiry", type: "uint64" },
    { name: "nonce", type: "uint256" },
    { name: "partnerId", type: "bytes32" },
  ],
} as const;

export interface WindowQuoteMessage extends QuoteMessage {
  /** Unix seconds: drawdowns are allowed from then until maturity. */
  windowStart: bigint;
}

/** WindowLockManager's EIP-712 domain: window quotes and their cancel quotes. */
export function windowQuoteDomain(chainId: number, windowLockManager: Address) {
  return {
    name: "WeaveOS WindowLockManager",
    version: "1",
    chainId,
    verifyingContract: windowLockManager,
  } as const;
}

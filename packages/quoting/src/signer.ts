import { hashTypedData, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  CANCEL_QUOTE_TYPES,
  QUOTE_TYPES,
  WINDOW_QUOTE_TYPES,
  quoteDomain,
  windowQuoteDomain,
  type CancelQuoteMessage,
  type QuoteMessage,
  type WindowQuoteMessage,
} from "./typed-data.js";

export interface QuoteSigner {
  readonly address: Address;
  sign(message: QuoteMessage): Promise<{ digest: Hex; signature: Hex }>;
  /**
   * Window quotes (2026-12-04), under WindowLockManager's domain. Absent where no
   * WindowLockManager is deployed: window quotes are then refused.
   */
  signWindow?(message: WindowQuoteMessage): Promise<{ digest: Hex; signature: Hex }>;
}

/** Signs early-cancellation prices (decision P6) with the same PRICER key and domain. */
export interface CancelQuoteSigner {
  readonly address: Address;
  signCancel(message: CancelQuoteMessage): Promise<{ digest: Hex; signature: Hex }>;
}

/**
 * Signs quotes with the PRICER key. Testnet reads the key from the environment; mainnet
 * moves it to HSM/MPC custody (docs/audit, "Known limitations") behind this interface.
 */
export function createSigner(
  privateKey: Hex,
  chainId: number,
  lockManager: Address,
  windowLockManager?: Address,
): QuoteSigner & CancelQuoteSigner {
  const account = privateKeyToAccount(privateKey);
  const domain = quoteDomain(chainId, lockManager);
  return {
    address: account.address,
    async sign(message) {
      const typed = { domain, types: QUOTE_TYPES, primaryType: "Quote" as const, message };
      const signature = await account.signTypedData(typed);
      return { digest: hashTypedData(typed), signature };
    },
    ...(windowLockManager
      ? {
          async signWindow(message: WindowQuoteMessage) {
            const typed = {
              domain: windowQuoteDomain(chainId, windowLockManager),
              types: WINDOW_QUOTE_TYPES,
              primaryType: "WindowQuote" as const,
              message,
            };
            const signature = await account.signTypedData(typed);
            return { digest: hashTypedData(typed), signature };
          },
        }
      : {}),
    async signCancel(message) {
      const typed = {
        domain,
        types: CANCEL_QUOTE_TYPES,
        primaryType: "CancelQuote" as const,
        message,
      };
      const signature = await account.signTypedData(typed);
      return { digest: hashTypedData(typed), signature };
    },
  };
}

/**
 * The same PRICER key signing CancelQuotes under WindowLockManager's domain, for cancelling the
 * remainder of a window lock: a LockManager cancel signature never works there, nor the reverse.
 */
export function createWindowCancelSigner(
  privateKey: Hex,
  chainId: number,
  windowLockManager: Address,
): CancelQuoteSigner {
  const account = privateKeyToAccount(privateKey);
  const domain = windowQuoteDomain(chainId, windowLockManager);
  return {
    address: account.address,
    async signCancel(message) {
      const typed = {
        domain,
        types: CANCEL_QUOTE_TYPES,
        primaryType: "CancelQuote" as const,
        message,
      };
      const signature = await account.signTypedData(typed);
      return { digest: hashTypedData(typed), signature };
    },
  };
}

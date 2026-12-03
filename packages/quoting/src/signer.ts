import { hashTypedData, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  CANCEL_QUOTE_TYPES,
  QUOTE_TYPES,
  quoteDomain,
  type CancelQuoteMessage,
  type QuoteMessage,
} from "./typed-data.js";

export interface QuoteSigner {
  readonly address: Address;
  sign(message: QuoteMessage): Promise<{ digest: Hex; signature: Hex }>;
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

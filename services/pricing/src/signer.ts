import { hashTypedData, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { QUOTE_TYPES, quoteDomain, type QuoteMessage } from "./typed-data.js";

export interface QuoteSigner {
  readonly address: Address;
  sign(message: QuoteMessage): Promise<{ digest: Hex; signature: Hex }>;
}

/**
 * Signs quotes with the PRICER key. Testnet reads the key from the environment; mainnet
 * moves it to HSM/MPC custody (docs/audit, "Known limitations") behind this interface.
 */
export function createSigner(privateKey: Hex, chainId: number, lockManager: Address): QuoteSigner {
  const account = privateKeyToAccount(privateKey);
  const domain = quoteDomain(chainId, lockManager);
  return {
    address: account.address,
    async sign(message) {
      const typed = { domain, types: QUOTE_TYPES, primaryType: "Quote" as const, message };
      const signature = await account.signTypedData(typed);
      return { digest: hashTypedData(typed), signature };
    },
  };
}

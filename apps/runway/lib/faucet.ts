/**
 * The sandbox faucet request for the company's wallet. Since the owner's faucet decision
 * (2026-12-03) the faucet sends EURC only when asked (`eurc: true`). Runway Lock never asked,
 * so a "Deliver EURC, receive USDC" lock could not be settled: its wallet had no EURC to
 * deliver. The Account page now has an "Also send test EURC" choice; only a real `true` asks.
 */
export interface FaucetBody {
  customerId: string;
  wallet?: string;
  eurc?: true;
}

export function faucetBody(
  company: { id: string; managedWallet?: string | null },
  input: unknown,
): FaucetBody {
  const wantsEurc =
    typeof input === "object" && input !== null && (input as { eurc?: unknown }).eurc === true;
  return {
    customerId: company.id,
    ...(company.managedWallet ? { wallet: company.managedWallet } : {}),
    ...(wantsEurc ? { eurc: true as const } : {}),
  };
}

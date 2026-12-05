/**
 * Owed payouts for WeaveOS-held sandbox wallets (testnet success metrics, item 9).
 *
 * When Settlement's float is short at maturity the lock still settles: the customer's delivery
 * is taken and the exact payout is recorded as owed to the receiver (PullPayer: `claimable`,
 * PaymentDeferred). Only the receiver can collect it, with `Settlement.claim(token)`, once the
 * float holds enough. A customer with its own wallet calls claim itself; for a sandbox
 * customer's managed wallet WeaveOS holds the key, so nobody would. This pass claims for them:
 * for each managed wallet still owed something (from the indexer's Settlement events), it reads
 * what is claimable and what Settlement holds, and claims from the wallet once the float covers
 * it. The money only moves from Settlement to the wallet it is owed to.
 *
 * WindowSettlement (window locks) owes payouts the same way, from a float of its own: the keeper
 * runs this pass once per settlement contract.
 *
 * Sandbox and local only (managed wallets exist nowhere else). Safe on two keepers: a second
 * claim of the same payout finds nothing claimable (or reverts NothingToClaim) and is logged.
 */
import { getAddress, type Address, type Hex } from "viem";
import type { PrismaClient } from "@certa/db";
import { safeError } from "@certa/platform";
import type { Log } from "./jobs.js";

export interface PayoutChain {
  chainId: number;
  /**
   * The settlement contract the payouts are owed by, as the indexer names its events:
   * Settlement (default), or WindowSettlement for window locks (2026-12-04), which owes its own.
   */
  contract?: "Settlement" | "WindowSettlement";
  /** Settlement.claimable(token, account): what is owed and not yet claimed. */
  claimable(token: Address, account: Address): Promise<bigint>;
  /** token.balanceOf(Settlement): a claim needs the whole amount there. */
  held(token: Address): Promise<bigint>;
  /** Settlement.claim(token) from the wallet of `key`. Throws if it reverted. */
  claim(key: Hex, token: Address): Promise<Hex>;
}

type Args = Record<string, string>;

/**
 * Owed amounts by token and receiver from Settlement's PaymentDeferred and Claimed events, as the
 * indexer recorded them. Only positive balances are returned.
 */
export function owedFromEvents(
  rows: Array<{ name: string; args: unknown }>,
): Array<{ token: Address; account: Address; owed: bigint }> {
  const owed = new Map<string, bigint>();
  for (const r of rows) {
    const a = r.args as Args;
    if (r.name === "PaymentDeferred" && a.token && a.to) {
      const k = `${getAddress(a.token)}:${getAddress(a.to)}`;
      owed.set(k, (owed.get(k) ?? 0n) + BigInt(a.amount ?? "0"));
    } else if (r.name === "Claimed" && a.token && a.account) {
      const k = `${getAddress(a.token)}:${getAddress(a.account)}`;
      owed.set(k, (owed.get(k) ?? 0n) - BigInt(a.amount ?? "0"));
    }
  }
  return [...owed.entries()]
    .filter(([, v]) => v > 0n)
    .map(([k, v]) => {
      const [token, account] = k.split(":") as [Address, Address];
      return { token, account, owed: v };
    });
}

export interface ClaimRun {
  /** Payouts claimed into their managed wallet this pass. */
  claimed: number;
  /** Owed, but Settlement does not hold enough of the token yet. */
  waiting: number;
  /** Claim sent and refused, or a read failed: tried again next pass. */
  failed: number;
}

/** One pass: claim every owed payout of a managed wallet that the float now covers. */
export async function claimOwedPayouts(
  db: PrismaClient,
  chain: PayoutChain,
  openKey: (cipher: string) => Hex,
  log: Log,
): Promise<ClaimRun> {
  const out: ClaimRun = { claimed: 0, waiting: 0, failed: 0 };
  const events = await db.chainEvent.findMany({
    where: {
      chainId: chain.chainId,
      contract: chain.contract ?? "Settlement",
      name: { in: ["PaymentDeferred", "Claimed"] },
    },
    select: { name: true, args: true },
  });
  const owed = owedFromEvents(events);
  if (owed.length === 0) return out;
  const customers = await db.customer.findMany({
    where: { managedWallet: { in: [...new Set(owed.map((o) => o.account))] } },
    select: { managedWallet: true, managedKeyCipher: true },
  });
  const keyOf = new Map(
    customers.flatMap((c) =>
      c.managedWallet && c.managedKeyCipher
        ? [[getAddress(c.managedWallet), c.managedKeyCipher] as const]
        : [],
    ),
  );
  for (const o of owed) {
    const cipher = keyOf.get(o.account);
    if (!cipher) continue; // Not a WeaveOS-held wallet: its owner claims.
    try {
      const amount = await chain.claimable(o.token, o.account);
      if (amount === 0n) continue; // Claimed meanwhile; the indexer has not seen it yet.
      if ((await chain.held(o.token)) < amount) {
        out.waiting++;
        continue;
      }
      const tx = await chain.claim(openKey(cipher), o.token);
      out.claimed++;
      log.info(
        { token: o.token, account: o.account, amount: amount.toString(), tx },
        "owed payout claimed for a managed wallet",
      );
    } catch (err) {
      out.failed++;
      log.warn(
        { err: safeError(err), token: o.token, account: o.account },
        "owed payout claim failed",
      );
    }
  }
  return out;
}

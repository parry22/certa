/**
 * POST /api/time-travel: the demo's sandbox clock. Moves an active lock's maturity to now
 * with SandboxStockLockManager.advanceMaturity (TIME_TRAVEL role, demo deployment only), then
 * publishes the latest Base mainnet NAV again, stamped now, as the first price at or after
 * the new maturity, so the lock can be settled on camera. Nobody can move a real chain's
 * clock; this moves the lock's date instead.
 */
import { stockById, stockLockManagerAbi } from "@certa/stock-locks";
import { NextResponse } from "next/server";
import { BaseError } from "viem";
import { explainError } from "../../../lib/errors";
import { reprintNow } from "../../../lib/mirror";
import { parseLockId } from "../../../lib/request";
import { loadNetwork, operatorAccount, operatorWallet, publicClient } from "../../../lib/server";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function POST(req: Request) {
  const parsed = parseLockId(await req.json().catch(() => null));
  if (!parsed.ok) return fail(400, parsed.error);
  const lockId = parsed.value;
  const loaded = loadNetwork();
  if (!loaded.ok) return fail(503, loaded.reason);
  const n = loaded.network;
  const operator = operatorAccount();
  if (!operator) return fail(503, "The demo's time machine is not configured.");

  const client = publicClient(n);
  const slm = n.deployment.stockLockManager;
  try {
    const lock = await client.readContract({
      address: slm,
      abi: stockLockManagerAbi,
      functionName: "getLock",
      args: [lockId],
    });
    if (lock.status !== 1) return fail(409, "This lock is not active.");
    const stock = stockById(lock.stockId);
    if (!stock) return fail(409, "Unknown stock.");
    const block = await client.getBlock();
    let hash: `0x${string}` | undefined;
    if (lock.maturity > block.timestamp) {
      const wallet = operatorWallet(n, operator);
      hash = await wallet.writeContract({
        account: operator,
        chain: wallet.chain,
        address: slm,
        abi: stockLockManagerAbi,
        functionName: "advanceMaturity",
        args: [lockId, block.timestamp],
      });
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 30_000 });
      if (receipt.status !== "success") return fail(502, "Time travel failed on-chain.");
    }
    const print = await reprintNow(n, client, operator, stock.symbol);
    return NextResponse.json({
      hash: hash ?? null,
      navTx: print.hash,
      roundId: print.roundId.toString(),
    });
  } catch (err) {
    console.error(
      "[stocks] time travel failed:",
      err instanceof BaseError ? err.shortMessage : err,
    );
    return fail(502, explainError(err));
  }
}

/**
 * POST /api/time-travel: the demo's sandbox clock. Moves an active lock's maturity to now
 * with SandboxLockManager.advanceMaturity (TIME_TRAVEL role, demo deployment only), so the
 * lock can be settled on camera instead of in 90 days. Nobody can move a real chain's clock;
 * this moves the lock's date instead.
 */
import { NextResponse } from "next/server";
import { BaseError } from "viem";
import { lockManagerAbi } from "../../../lib/abi";
import { explainError } from "../../../lib/errors";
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
  try {
    const lock = await client.readContract({
      address: n.contracts.lockManager,
      abi: lockManagerAbi,
      functionName: "getLock",
      args: [lockId],
    });
    if (lock.status !== 1) return fail(409, "This lock is not active.");
    const block = await client.getBlock();
    if (lock.maturity <= block.timestamp) return NextResponse.json({ alreadyMatured: true });

    const wallet = operatorWallet(n, operator);
    const hash = await wallet.writeContract({
      account: operator,
      chain: wallet.chain,
      address: n.contracts.lockManager,
      abi: lockManagerAbi,
      functionName: "advanceMaturity",
      args: [lockId, block.timestamp],
    });
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 30_000 });
    if (receipt.status !== "success") return fail(502, "Time travel failed on-chain.");
    return NextResponse.json({ hash, maturity: block.timestamp.toString() });
  } catch (err) {
    console.error(
      "[stocks] time travel failed:",
      err instanceof BaseError ? err.shortMessage : err,
    );
    return fail(502, explainError(err));
  }
}

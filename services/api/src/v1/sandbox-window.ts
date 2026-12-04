/**
 * Sandbox time travel for window locks (2026-12-04). POST /v1/sandbox/locks/{id}/advance moves
 * a window lock on SandboxWindowLockManager, which shifts the window start and the maturity
 * back by the same amount, so the window keeps its length:
 *
 *   to: window_start  the window opens now (the earliest drawdown)
 *   to: mid_window    now is halfway through the window
 *   to: maturity      the lock matures now (the remainder can settle)
 *   to: grace_end     the lock is past its default grace (the keeper defaults the remainder)
 *
 * Nothing moves later: a target at or after the lock's place in time is refused.
 */
import type { ApiLock, Lock as MirrorRow, Quote } from "@certa/db";
import { audit, type Db, type Principal } from "@certa/platform";
import { wrongState } from "./errors.js";
import { lockView } from "./locks.js";
import type { SandboxChain } from "./sandbox.js";

export type AdvanceTarget = "maturity" | "grace_end" | "window_start" | "mid_window";

const secs = (d: Date) => BigInt(Math.floor(d.getTime() / 1000));

/**
 * The new maturity for `to`, given the chain's time and the lock's window. Window start and
 * maturity move together, so the target for the window is translated into one for maturity.
 */
export function windowTarget(
  to: AdvanceTarget,
  now: bigint,
  windowStart: bigint,
  maturity: bigint,
  grace: bigint,
): { maturity: bigint; refusal: string | null } {
  const length = maturity - windowStart;
  switch (to) {
    case "window_start":
      return {
        maturity: now + length,
        refusal: windowStart <= now ? "This lock's window is already open." : null,
      };
    case "mid_window": {
      const target = now + (length - length / 2n);
      return {
        maturity: target,
        refusal: target >= maturity ? "This lock is already halfway through its window." : null,
      };
    }
    case "maturity":
      return { maturity: now, refusal: now >= maturity ? "This lock has already matured." : null };
    case "grace_end": {
      const target = now - grace;
      return {
        maturity: target,
        refusal: target >= maturity ? "This lock is already past its default grace." : null,
      };
    }
  }
}

export async function advanceWindowLock(
  db: Db,
  chain: SandboxChain & {
    advanceMaturity: NonNullable<SandboxChain["advanceMaturity"]>;
  },
  p: Principal,
  to: AdvanceTarget,
  { a, q, m }: { a: ApiLock; q: Quote; m: MirrorRow },
) {
  if (!m.windowStart) throw wrongState("This lock has no window.");
  const now = await chain.time();
  const grace = to === "grace_end" ? await chain.graceFor(secs(m.openedAt)) : 0n;
  const current = secs(a.maturity);
  const t = windowTarget(to, now, secs(m.windowStart), current, grace);
  if (t.refusal) throw wrongState(t.refusal);
  const tx = await chain.advanceMaturity(BigInt(m.onchainId.toFixed()), t.maturity);
  const shift = current - t.maturity;
  const start = secs(m.windowStart) - shift;
  const maturity = new Date(Number(t.maturity) * 1000);
  const windowStart = new Date(Number(start > 0n ? start : 0n) * 1000);
  // The indexer writes the same on MaturityAdvanced and WindowAdvanced; written here too so the
  // answer, and a drawdown or settle straight after, already see it.
  const updated = await db.apiLock.update({ where: { id: a.id }, data: { maturity } });
  const mirror = await db.lock.update({ where: { id: m.id }, data: { maturity, windowStart } });
  await audit(db, p, "sandbox.time_travel", `api_lock:${a.id}`, {
    before: { maturity: a.maturity.toISOString(), windowStart: m.windowStart.toISOString() },
    after: { maturity: maturity.toISOString(), windowStart: windowStart.toISOString(), to, tx },
  });
  return {
    status: 200,
    body: { ...lockView(updated, q, mirror, m.chainId), transactions: [], submitted: [tx] },
  };
}

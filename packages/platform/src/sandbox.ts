/**
 * The developer sandbox's scenarios, as the API and the keeper read them (Phase 5, X8).
 * Sandbox tools exist only where there is no real money: local runs and the sandbox.
 */
import type { Db } from "./auth.js";

export const sandboxToolsAllowed = (env: string) => env === "local" || env === "sandbox";

/** The market move in force for an organisation's marks, in basis points (0 when none). */
export async function rateMoveBps(db: Db, organisationId: string, now: Date): Promise<number> {
  const s = await db.sandboxScenario.findFirst({
    where: { organisationId, type: "rate_move", expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
  });
  return s?.bps ?? 0;
}

/** When a quote's 30 seconds end: its own expiry, or earlier if the sandbox expired it. */
export async function quoteExpiry(db: Db, q: { id: string; expiry: Date }): Promise<Date> {
  const forced = await db.sandboxScenario.findFirst({
    where: { type: "quote_expiry", quoteId: q.id },
    orderBy: { createdAt: "asc" },
  });
  return forced && forced.createdAt < q.expiry ? forced.createdAt : q.expiry;
}

/**
 * The public HedgeRule and HedgeRuleRun objects (GET /v1/hedge-rules…, and the data of the
 * hedge_rule.* webhooks).
 */
import type { HedgeRule, HedgeRuleRun } from "@certa/db";
import type { Cadence } from "./schedule.js";

export function cadenceOf(r: HedgeRule): Cadence {
  switch (r.cadence) {
    case "monthly":
      return { type: "monthly", dayOfMonth: r.dayOfMonth ?? 1, hourUtc: r.hourUtc };
    case "weekly":
      return { type: "weekly", dayOfWeek: r.dayOfWeek ?? 1, hourUtc: r.hourUtc };
    default:
      return { type: "minutes", everyMinutes: r.everyMinutes ?? 60 };
  }
}

export function ruleView(r: HedgeRule) {
  const live = r.status === "active";
  return {
    id: r.id,
    mode: r.mode,
    customerId: r.customerId,
    name: r.name,
    pair: r.pair,
    side: r.side,
    amount: r.amount.toFixed(),
    amountCurrency: r.amountCurrency,
    hedgeBps: r.hedgeBps,
    cadence: cadenceOf(r),
    tenorSeconds: r.tenorSeconds,
    execution: r.execution,
    maxPerRunUsdc: r.maxPerRunUsdc?.toFixed() ?? null,
    status: r.status,
    // Only an active rule has a next run; a paused one starts again from its resume.
    nextPaymentAt: live ? r.nextSlotAt.toISOString() : null,
    nextRunAt: live ? r.nextFireAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function runView(
  x: HedgeRuleRun,
  r: Pick<HedgeRule, "customerId" | "pair" | "side" | "amountCurrency">,
) {
  return {
    id: x.id,
    ruleId: x.ruleId,
    mode: x.mode,
    customerId: r.customerId,
    pair: r.pair,
    side: r.side,
    paymentAt: x.slotAt.toISOString(),
    scheduledAt: x.scheduledAt.toISOString(),
    firedAt: x.firedAt.toISOString(),
    finishedAt: x.finishedAt?.toISOString() ?? null,
    trigger: x.trigger,
    outcome: x.outcome,
    attempts: x.attempts,
    targetAmount: x.targetAmount.toFixed(),
    amountCurrency: r.amountCurrency,
    usdcNotional: x.usdcNotional?.toFixed() ?? null,
    capped: x.capped,
    quoteId: x.quoteId,
    lockId: x.lockId,
    errorCode: x.errorCode,
    reason: x.reason,
    createdAt: x.createdAt.toISOString(),
  };
}

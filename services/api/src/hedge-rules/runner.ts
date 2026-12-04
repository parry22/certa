/**
 * Runs hedge rules (2026-12-04). The keeper calls `runDueRules` on a timer; the sandbox's
 * run-next route calls `runNext`. Both quote and lock through the same functions as
 * POST /v1/quotes and POST /v1/locks (`quoteForCustomer`, `acceptQuote`), so a scheduled run
 * meets every check a partner's own request does: KYB, the risk limits and the pause, stale or
 * disagreeing feeds, the venue's depth, the per-customer quote cap.
 *
 * Exactly once per payment date:
 * - A slot is claimed in one transaction that moves the rule's `nextSlotAt` on (only if it
 *   still holds the slot being claimed) and inserts the run; (rule, slot) is unique. Two
 *   keepers, or a keeper and run-next, can race for a slot: one claim wins, the other changes
 *   nothing.
 * - A claimed run is worked on by whoever claimed it. A run left `running` (a crash, or an
 *   error worth another try) is picked up again after RESUME_AFTER_MS by one keeper only (its
 *   `attempts` is the guard). Before quoting again it asks LockManager whether the earlier
 *   quote's nonce was used: if so the lock exists and is recorded, never sent twice; if not,
 *   that quote has expired on-chain and can never be used, so a new quote is safe.
 * - A refusal (a limit, the pause, a stale price, KYB, a tenor out of range…) is the run's
 *   outcome: recorded with its reason, sent as hedge_rule.failed, never retried. Only errors
 *   that say nothing about the request (the chain or a database unreachable, rate limited) are
 *   tried again, at most MAX_ATTEMPTS times.
 */
import { WAD } from "@certa/pricing-model";
import { MemoryQuoteStore, indicativeRates } from "@certa/quoting";
import {
  audit,
  emit,
  safeError,
  type Db,
  type EventType,
  type Mode,
  type Principal,
} from "@certa/platform";
import type { HedgeRule, HedgeRuleRun, PrismaClient } from "@certa/db";
import { ApiError } from "../v1/errors.js";
import { acceptQuote, type LockDeps } from "../v1/locks.js";
import { customerOf, quoteForCustomer, refusal, type QuotingDeps } from "../v1/quotes.js";
import { cadenceOf, runView } from "./views.js";
import { dueSlots, fireAt, slotAfter } from "./schedule.js";

/** Tries per run before an error that is not a refusal ends it as `failed`. */
export const MAX_ATTEMPTS = 3;
/**
 * A `running` run untouched this long is picked up again. Longer than a quote's life plus the
 * keeper's margin for a transaction still in flight (QUOTE_EXPIRY_MARGIN_MS), so by then an
 * earlier attempt's quote is either used on-chain or can never be.
 */
export const RESUME_AFTER_MS = 3 * 60_000;
/** Rules started per pass; the rest wait for the next pass. */
export const RULES_PER_PASS = 50;

export interface HedgeRunnerLog {
  info(o: object, msg: string): void;
  warn(o: object, msg: string): void;
  error(o: object, msg: string): void;
}

export interface HedgeRunnerDeps {
  db: PrismaClient;
  /** The quote engine, as POST /v1/quotes uses it. Null: runs fail with UNAVAILABLE. */
  quoting: QuotingDeps | null;
  /** The lock chain and wallet keys, as POST /v1/locks uses them. */
  locks: LockDeps;
  now: () => Date;
  log?: HedgeRunnerLog;
}

type Outcome = "ok" | "refused" | "failed";

/** Errors that say nothing about the request: worth another try. */
const RETRYABLE = new Set([
  "RATE_LIMITED",
  "UNAVAILABLE",
  "INTERNAL",
  "IDEMPOTENCY_KEY_IN_USE",
  // No safe price this minute (a feed behind, or two disagreeing): nothing quoted, and feeds
  // usually recover within minutes. Never locked on such a price; failed after the tries.
  "STALE_PRICE",
  "FEEDS_DISAGREE",
  // The quote ran out before the lock was sent: nothing was booked, a new quote is safe.
  "QUOTE_EXPIRED",
  // The chain refused, or the receipt never came. Tried again only through `resume`, which
  // first asks LockManager whether the quote's nonce was used: never a second lock.
  "TRANSACTION_FAILED",
]);

/** What a hedge rule acts as: its organisation, with the scopes to quote and lock. */
export function rulePrincipal(r: Pick<HedgeRule, "id" | "organisationId" | "mode">): Principal {
  return {
    organisationId: r.organisationId,
    mode: r.mode as Mode,
    scopes: new Set(["read", "quote", "lock"]),
    actor: { kind: "hedge_rule", id: r.id },
    onBehalfOf: false,
  };
}

/** amount × hedgeBps / 10,000, rounded down. */
export const targetOf = (r: Pick<HedgeRule, "amount" | "hedgeBps">) =>
  (BigInt(r.amount.toFixed()) * BigInt(r.hedgeBps)) / 10_000n;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** The lock's reference: the rule's name and the payment date (time too for minute rules). */
export function referenceFor(r: Pick<HedgeRule, "name" | "cadence">, slot: Date): string {
  const iso = slot.toISOString();
  const when =
    r.cadence === "minutes" ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z` : iso.slice(0, 10);
  return `${r.name.trim()} · ${when}`.slice(0, 100);
}

/**
 * The USDC notional that hedges `target`. A USDC amount is the notional itself. A EURC amount
 * (a euro payroll) is sized at the indicative forward for the payment date, a moment before the
 * quote, so the EURC leg lands within a few basis points of the target (the quote may move by
 * a tick in between). Capped at the rule's max per run.
 */
async function sizeRun(
  d: HedgeRunnerDeps,
  rule: HedgeRule,
  target: bigint,
  slot: Date,
): Promise<{ notional: bigint; capped: boolean }> {
  let notional = target;
  if (rule.amountCurrency !== "USDC") {
    const q = d.quoting!;
    const org = await d.db.organisation.findUniqueOrThrow({ where: { id: rule.organisationId } });
    const { minTenorSeconds, maxTenorSeconds } = q.engine.config.pricing;
    const left = Math.floor((slot.getTime() - d.now().getTime()) / 1000);
    const tenor = Math.min(maxTenorSeconds, Math.max(minTenorSeconds, left));
    const out = await indicativeRates(
      { ...q.engine, quotes: new MemoryQuoteStore() },
      {
        pair: rule.pair as "USDC/EURC",
        side: rule.side as "sell_base" | "buy_base",
        usdcNotional: target,
        tenorsSeconds: [tenor],
        tier: org.feeTier,
        markupBps: org.markupBps,
      },
    ).catch((e: unknown) => refusal(e, q.engine.clock.now()));
    // The EURC leg is notional × rate on both sides.
    notional = ceilDiv(target * WAD, out.rates[0]!.rate);
  }
  const cap = rule.maxPerRunUsdc ? BigInt(rule.maxPerRunUsdc.toFixed()) : null;
  if (cap !== null && notional > cap) return { notional: cap, capped: true };
  return { notional, capped: false };
}

async function record(
  db: Db,
  rule: HedgeRule,
  run: HedgeRuleRun,
  type: EventType,
  now: Date,
): Promise<void> {
  const data = runView(run, rule);
  await emit(db, { organisationId: rule.organisationId, mode: rule.mode as Mode, type, data }, now);
  await audit(db, rulePrincipal(rule), type, `hedge_rule_run:${run.id}`, { after: data });
}

/** End a run with a refusal or failure: the outcome, hedge_rule.failed and an audit row. */
async function finish(
  d: HedgeRunnerDeps,
  rule: HedgeRule,
  run: HedgeRuleRun,
  outcome: Exclude<Outcome, "ok">,
  code: string,
  reason: string,
): Promise<HedgeRuleRun> {
  const now = d.now();
  return d.db.$transaction(async (tx) => {
    const { count } = await tx.hedgeRuleRun.updateMany({
      where: { id: run.id, outcome: "running", attempts: run.attempts },
      data: {
        outcome,
        errorCode: code,
        reason: reason.slice(0, 500),
        finishedAt: now,
        updatedAt: now,
      },
    });
    const row = await tx.hedgeRuleRun.findUniqueOrThrow({ where: { id: run.id } });
    if (count === 1) await record(tx, rule, row, "hedge_rule.failed", now);
    return row;
  });
}

function describe(e: unknown): { code: string; reason: string } {
  if (e instanceof ApiError) return { code: e.code, reason: e.message };
  return { code: "INTERNAL", reason: safeError(e).message };
}

/**
 * Work a claimed run (attempts already counted for this try) to its outcome: quote, lock,
 * record. Errors worth another try leave it `running` with the error noted, for a later pass.
 */
async function work(d: HedgeRunnerDeps, rule: HedgeRule, run: HedgeRuleRun): Promise<HedgeRuleRun> {
  const p = rulePrincipal(rule);
  const now = d.now();
  if (rule.execution === "notify") {
    return d.db.$transaction(async (tx) => {
      const row = await tx.hedgeRuleRun.update({
        where: { id: run.id },
        data: { outcome: "ok", finishedAt: now, updatedAt: now },
      });
      await record(tx, rule, row, "hedge_rule.due", now);
      return row;
    });
  }
  try {
    if (!d.quoting || !d.locks.chain) {
      throw new ApiError(
        503,
        "UNAVAILABLE",
        "Quotes or locks are not configured where the keeper runs (PRICER_PRIVATE_KEY, contracts).",
      );
    }
    let quoteId = run.quoteId;
    if (!quoteId) {
      const target = BigInt(run.targetAmount.toFixed());
      if (target === 0n) {
        throw new ApiError(422, "INVALID_REQUEST", "The share to hedge rounds to zero.");
      }
      const customer = await customerOf(d.db, p, rule.customerId);
      if (!customer.managedWallet) {
        throw new ApiError(
          422,
          "INVALID_REQUEST",
          "A managed rule needs the customer's WeaveOS-held sandbox wallet (managedWallet).",
        );
      }
      const { notional, capped } = await sizeRun(d, rule, target, run.slotAt);
      const { stored } = await quoteForCustomer(d.quoting, {
        db: d.db,
        principal: p,
        body: {
          pair: rule.pair as "USDC/EURC",
          side: rule.side as "sell_base" | "buy_base",
          usdcNotional: notional.toString(),
          maturity: run.slotAt.toISOString(),
          customerId: rule.customerId,
          wallet: customer.managedWallet,
        },
      });
      quoteId = stored.id;
      // Only while this try still owns the run (attempts unchanged).
      const { count } = await d.db.hedgeRuleRun.updateMany({
        where: { id: run.id, outcome: "running", attempts: run.attempts, quoteId: null },
        data: { quoteId, usdcNotional: notional.toString(), capped, updatedAt: d.now() },
      });
      if (count === 0) return d.db.hedgeRuleRun.findUniqueOrThrow({ where: { id: run.id } });
    }
    const qid = quoteId;
    return await d.db.$transaction(
      async (tx) => {
        // The same call as POST /v1/locks with execution managed: it sends from the customer's
        // managed wallet inside this transaction, or records a lock an earlier try already sent.
        const out = await acceptQuote(d.locks, {
          db: tx,
          principal: p,
          body: { quoteId: qid, execution: "managed", reference: referenceFor(rule, run.slotAt) },
          now: d.now(),
          ...(d.log ? { log: d.log } : {}),
        });
        const { count } = await tx.hedgeRuleRun.updateMany({
          where: { id: run.id, outcome: "running", attempts: run.attempts },
          data: {
            outcome: "ok",
            lockId: out.body.id,
            finishedAt: d.now(),
            updatedAt: d.now(),
            errorCode: null,
            reason: null,
          },
        });
        // Another try took the run over meanwhile; it records the same lock.
        if (count === 0) throw new Superseded();
        const row = await tx.hedgeRuleRun.findUniqueOrThrow({ where: { id: run.id } });
        await record(tx, rule, row, "hedge_rule.fired", d.now());
        return row;
      },
      { timeout: 60_000, maxWait: 5_000 },
    );
  } catch (e) {
    if (e instanceof Superseded) {
      return d.db.hedgeRuleRun.findUniqueOrThrow({ where: { id: run.id } });
    }
    const { code, reason } = describe(e);
    if (!RETRYABLE.has(code)) return finish(d, rule, run, "refused", code, reason);
    if (run.attempts >= MAX_ATTEMPTS) return finish(d, rule, run, "failed", code, reason);
    // Left running with the error noted; `resume` picks it up after RESUME_AFTER_MS.
    d.log?.warn({ ruleId: rule.id, runId: run.id, code }, "hedge rule run will be tried again");
    await d.db.hedgeRuleRun.updateMany({
      where: { id: run.id, outcome: "running", attempts: run.attempts },
      data: { errorCode: code, reason: reason.slice(0, 500), updatedAt: d.now() },
    });
    return d.db.hedgeRuleRun.findUniqueOrThrow({ where: { id: run.id } });
  }
}

class Superseded extends Error {}

/**
 * Claim the rule's next payment and insert its run, in one transaction. `force` (the sandbox's
 * run-next) claims the next payment even though its run is not due yet. Null when there is
 * nothing to claim, or another claim got there first.
 */
export async function claimNext(
  d: HedgeRunnerDeps,
  rule: HedgeRule,
  trigger: "schedule" | "sandbox",
  force = false,
): Promise<{ run: HedgeRuleRun | null; missed: number }> {
  const now = d.now();
  const cadence = cadenceOf(rule);
  const slots = force
    ? (() => {
        const due = dueSlots(cadence, rule.tenorSeconds, rule.nextSlotAt, now);
        // Not due yet: the next payment itself. Due: as the schedule would run it.
        return due.run
          ? due
          : {
              run: rule.nextSlotAt,
              missed: [],
              skipped: 0,
              next: slotAfter(cadence, rule.nextSlotAt),
            };
      })()
    : dueSlots(cadence, rule.tenorSeconds, rule.nextSlotAt, now);
  const target = targetOf(rule).toString();
  try {
    return await d.db.$transaction(async (tx) => {
      const { count } = await tx.hedgeRule.updateMany({
        where: { id: rule.id, status: "active", nextSlotAt: rule.nextSlotAt },
        data: { nextSlotAt: slots.next, nextFireAt: fireAt(slots.next, rule.tenorSeconds) },
      });
      if (count === 0) return NOTHING;
      // Payments the keeper was not running for: recorded, so a gap shows in the history.
      // History lists runs newest first by createdAt: older payments get earlier instants.
      const at = (i: number) => new Date(now.getTime() - (slots.missed.length - i));
      for (const [i, slot] of slots.missed.entries()) {
        const missed = await tx.hedgeRuleRun.create({
          data: {
            createdAt: at(i),
            updatedAt: now,
            ruleId: rule.id,
            organisationId: rule.organisationId,
            mode: rule.mode,
            slotAt: slot,
            scheduledAt: fireAt(slot, rule.tenorSeconds),
            firedAt: now,
            finishedAt: now,
            trigger,
            outcome: "refused",
            targetAmount: target,
            errorCode: "MISSED",
            reason:
              "This payment's run was due while the scheduler was not running, and the next payment was already due too. Only the latest is hedged.",
          },
        });
        await record(tx, rule, missed, "hedge_rule.failed", now);
      }
      if (!slots.run) return { run: null, missed: slots.missed.length };
      const run = await tx.hedgeRuleRun.create({
        data: {
          createdAt: now,
          // Set from the runner's clock, which `resume` compares it with (not the client's).
          updatedAt: now,
          ruleId: rule.id,
          organisationId: rule.organisationId,
          mode: rule.mode,
          slotAt: slots.run,
          scheduledAt: fireAt(slots.run, rule.tenorSeconds),
          firedAt: now,
          trigger,
          outcome: "running",
          attempts: 1,
          targetAmount: target,
        },
      });
      return { run, missed: slots.missed.length };
    });
  } catch (e) {
    // (rule, slot) already has a run: someone else claimed it.
    if ((e as { code?: string }).code === "P2002") return NOTHING;
    throw e;
  }
}

const NOTHING = { run: null, missed: 0 } as const;

/**
 * Pick up a run left `running` (a crash, or an error worth another try). One keeper wins it,
 * by moving `attempts` on; past MAX_ATTEMPTS it ends as failed, unless its lock exists.
 */
async function resume(d: HedgeRunnerDeps, run: HedgeRuleRun): Promise<HedgeRuleRun | null> {
  const rule = await d.db.hedgeRule.findUnique({ where: { id: run.ruleId } });
  if (!rule) return null;
  let nonceUsed = false;
  let quoteDead = false;
  if (run.quoteId) {
    const q = await d.db.quote.findUnique({ where: { id: run.quoteId } });
    if (q && d.locks.chain) {
      nonceUsed = await d.locks.chain.quoteNonceUsed(BigInt(q.nonce.toFixed()));
      // Expired on our clock with margin: LockManager refuses it from now on.
      quoteDead = !nonceUsed && q.expiry.getTime() + RESUME_AFTER_MS <= d.now().getTime();
      // Neither used nor dead yet: an earlier try's transaction may still land. Wait.
      if (!nonceUsed && !quoteDead) return null;
    } else if (!q) {
      quoteDead = true;
    } else {
      return null;
    }
  }
  // Only if the run is still as read: the checks above were made on this quote.
  const out = await d.db.hedgeRuleRun.updateMany({
    where: { id: run.id, outcome: "running", attempts: run.attempts, quoteId: run.quoteId },
    data: {
      attempts: run.attempts + 1,
      updatedAt: d.now(),
      ...(quoteDead ? { quoteId: null, usdcNotional: null, capped: false } : {}),
    },
  });
  if (out.count === 0) return null;
  const mine = await d.db.hedgeRuleRun.findUniqueOrThrow({ where: { id: run.id } });
  if (!nonceUsed) {
    if (rule.status !== "active") {
      return finish(
        d,
        rule,
        mine,
        "refused",
        "RULE_PAUSED",
        "The rule was paused before this run could finish.",
      );
    }
    if (run.attempts >= MAX_ATTEMPTS) {
      return finish(
        d,
        rule,
        mine,
        "failed",
        run.errorCode ?? "INTERNAL",
        run.reason ?? "The run did not finish after several tries.",
      );
    }
  }
  return work(d, rule, mine);
}

/**
 * One keeper pass: pick up stalled runs, then claim and run every rule whose next run is due.
 * Safe on any number of keepers at once. `organisationId` limits the pass to one tenant
 * (tests).
 */
export async function runDueRules(
  d: HedgeRunnerDeps,
  opts: { organisationId?: string } = {},
): Promise<{ fired: number; refused: number; failed: number; retrying: number }> {
  const now = d.now();
  const tally = { fired: 0, refused: 0, failed: 0, retrying: 0 };
  const count = (r: HedgeRuleRun | null) => {
    if (!r) return;
    if (r.outcome === "ok") tally.fired++;
    else if (r.outcome === "refused") tally.refused++;
    else if (r.outcome === "failed") tally.failed++;
    else tally.retrying++;
  };
  const stalled = await d.db.hedgeRuleRun.findMany({
    where: {
      outcome: "running",
      updatedAt: { lte: new Date(now.getTime() - RESUME_AFTER_MS) },
      ...(opts.organisationId ? { organisationId: opts.organisationId } : {}),
    },
    orderBy: { updatedAt: "asc" },
    take: RULES_PER_PASS,
  });
  for (const run of stalled) {
    try {
      count(await resume(d, run));
    } catch (e) {
      d.log?.error({ err: safeError(e), runId: run.id }, "hedge rule resume failed");
    }
  }
  const due = await d.db.hedgeRule.findMany({
    where: {
      status: "active",
      nextFireAt: { lte: now },
      ...(opts.organisationId ? { organisationId: opts.organisationId } : {}),
    },
    orderBy: { nextFireAt: "asc" },
    take: RULES_PER_PASS,
  });
  for (const rule of due) {
    try {
      const { run, missed } = await claimNext(d, rule, "schedule");
      tally.refused += missed;
      if (run) count(await work(d, rule, run));
    } catch (e) {
      d.log?.error({ err: safeError(e), ruleId: rule.id }, "hedge rule run failed");
    }
  }
  return tally;
}

/** The sandbox's run-next: claim the rule's next payment now and run it. Null: lost the race. */
export async function runNext(d: HedgeRunnerDeps, rule: HedgeRule): Promise<HedgeRuleRun | null> {
  const { run } = await claimNext(d, rule, "sandbox", true);
  return run ? work(d, rule, run) : null;
}

/**
 * Hedge rules on /v1 (2026-12-04): "hedge 70% of the monthly euro payroll, paid on the 25th".
 * The keeper fires each payment's run (services/api/src/hedge-rules/runner.ts); these routes
 * create, change, pause and archive rules and read their run history.
 *
 * Execution `managed` locks from the customer's WeaveOS-held wallet, as POST /v1/locks does with
 * `execution: managed`: sandbox only. `notify` makes no quote or lock (a quote lives 30
 * seconds, too short for someone to sign later): each payment's run sends `hedge_rule.due` with
 * the amount and payment date, and the partner locks as usual.
 */
import type { CertaConfig } from "@certa/config";
import type { HedgeRule } from "@certa/db";
import { audit, sandboxToolsAllowed, type Db, type Principal } from "@certa/platform";
import { ApiError, notFound, wrongState } from "./errors.js";
import { page, pageArgs, type PageQuery } from "./pagination.js";
import { customerOf } from "./quotes.js";
import { managedWalletsAllowed } from "./customers.js";
import type { V1Router } from "./router.js";
import { cadenceProblem, fireAt, firstSlot, type Cadence } from "../hedge-rules/schedule.js";
import { cadenceOf, ruleView, runView } from "../hedge-rules/views.js";

/** Rules not archived, per organisation and mode: each costs the keeper a little every pass. */
export const MAX_RULES = 25;

export interface HedgeRuleDeps {
  env: string;
  config: CertaConfig;
}

type RuleBody = {
  customerId: string;
  name: string;
  pair: "USDC/EURC";
  side: "sell_base" | "buy_base";
  amount: string;
  amountCurrency: "USDC" | "EURC";
  hedgeBps: number;
  cadence: Cadence;
  tenorSeconds: number;
  execution?: "managed" | "notify";
  maxPerRunUsdc?: string;
};

type UpdateBody = {
  status?: "active" | "paused";
  name?: string;
  amount?: string;
  hedgeBps?: number;
  maxPerRunUsdc?: string | null;
};

/** The shortest tenor a rule may use: the engine's minimum, a quote's life, and 5 minutes. */
export const minRuleTenor = (config: CertaConfig) =>
  config.pricing.minTenorSeconds + config.pricing.quoteTtlSeconds + 300;

export async function loadRule(db: Db, p: Principal, id: string): Promise<HedgeRule> {
  const r = await db.hedgeRule.findFirst({
    where: { id, organisationId: p.organisationId, mode: p.mode },
  });
  if (!r) throw notFound("hedge rule");
  return r;
}

function checkTenor(config: CertaConfig, tenorSeconds: number) {
  const min = minRuleTenor(config);
  const max = config.pricing.maxTenorSeconds;
  if (tenorSeconds < min || tenorSeconds > max) {
    throw new ApiError(
      400,
      "TENOR_OUT_OF_RANGE",
      `A rule fires from ${Math.ceil(min / 60)} minutes to ${max / 86_400} days before each payment.`,
      "tenorSeconds",
    );
  }
}

export function registerHedgeRules(r: V1Router, d: HedgeRuleDeps): void {
  r.op<RuleBody>("createHedgeRule", { kind: "principal", scope: "lock" }, async (c) => {
    const p = c.principal;
    const b = c.body;
    const execution = b.execution ?? "managed";
    const problem = cadenceProblem(b.cadence);
    if (problem) throw new ApiError(400, "INVALID_REQUEST", problem.message, problem.field);
    if (b.cadence.type === "minutes" && !sandboxToolsAllowed(d.env)) {
      throw new ApiError(
        422,
        "NOT_AVAILABLE_IN_MODE",
        "Minute cadences are for sandbox demos only. Use monthly or weekly.",
        "cadence",
      );
    }
    checkTenor(d.config, b.tenorSeconds);
    if (BigInt(b.amount) === 0n) {
      throw new ApiError(400, "INVALID_REQUEST", "The amount must be above zero.", "amount");
    }
    const customer = await customerOf(c.db, p, b.customerId);
    if (execution === "managed") {
      if (!managedWalletsAllowed(d.env)) {
        throw new ApiError(
          422,
          "NOT_AVAILABLE_IN_MODE",
          "Managed execution is a sandbox feature (sk_test_ keys only). Use execution: notify.",
          "execution",
        );
      }
      if (!customer.managedWallet) {
        throw new ApiError(
          422,
          "INVALID_REQUEST",
          "A managed rule locks from the customer's WeaveOS-held wallet: create the customer with managedWallet: true.",
          "customerId",
        );
      }
    }
    const open = await c.db.hedgeRule.count({
      where: { organisationId: p.organisationId, mode: p.mode, status: { not: "archived" } },
    });
    if (open >= MAX_RULES) {
      throw new ApiError(
        422,
        "LIMIT_EXCEEDED",
        `At most ${MAX_RULES} hedge rules per organisation. Archive one first.`,
      );
    }
    const slot = firstSlot(b.cadence, b.tenorSeconds, c.now);
    const rule = await c.db.hedgeRule.create({
      data: {
        organisationId: p.organisationId,
        mode: p.mode,
        customerId: customer.id,
        name: b.name,
        pair: b.pair,
        side: b.side,
        amount: b.amount,
        amountCurrency: b.amountCurrency,
        hedgeBps: b.hedgeBps,
        cadence: b.cadence.type,
        dayOfMonth: b.cadence.type === "monthly" ? b.cadence.dayOfMonth : null,
        dayOfWeek: b.cadence.type === "weekly" ? b.cadence.dayOfWeek : null,
        hourUtc: b.cadence.type === "minutes" ? 0 : b.cadence.hourUtc,
        everyMinutes: b.cadence.type === "minutes" ? b.cadence.everyMinutes : null,
        tenorSeconds: b.tenorSeconds,
        execution,
        maxPerRunUsdc: b.maxPerRunUsdc ?? null,
        status: "active",
        nextSlotAt: slot,
        nextFireAt: fireAt(slot, b.tenorSeconds),
        createdAt: c.now,
      },
    });
    const view = ruleView(rule);
    await audit(c.db, p, "hedge_rule.created", `hedge_rule:${rule.id}`, { after: view });
    return { status: 201, body: view };
  });

  r.op<unknown, Record<string, string>, PageQuery & { customerId?: string; status?: string }>(
    "listHedgeRules",
    { kind: "principal", scope: "read" },
    async (c) => {
      const p = c.principal;
      const q = c.query;
      const scope = {
        organisationId: p.organisationId,
        mode: p.mode,
        ...(q.customerId ? { customerId: q.customerId } : {}),
        ...(q.status ? { status: q.status } : {}),
      };
      const args = await pageArgs(q, (id) =>
        c.db.hedgeRule.findFirst({
          where: { id, ...scope },
          select: { id: true, createdAt: true },
        }),
      );
      const rows = await c.db.hedgeRule.findMany({ ...args, where: { ...scope, ...args.where } });
      return { status: 200, body: page(rows, q, ruleView) };
    },
  );

  r.op<unknown, { id: string }>(
    "getHedgeRule",
    { kind: "principal", scope: "read" },
    async (c) => ({
      status: 200,
      body: ruleView(await loadRule(c.db, c.principal, c.params.id)),
    }),
  );

  r.op<UpdateBody, { id: string }>(
    "updateHedgeRule",
    { kind: "principal", scope: "lock" },
    async (c) => {
      const p = c.principal;
      const b = c.body;
      const before = await loadRule(c.db, p, c.params.id);
      if (before.status === "archived") {
        throw wrongState("This hedge rule is archived. Create a new one.");
      }
      if (b.amount !== undefined && BigInt(b.amount) === 0n) {
        throw new ApiError(400, "INVALID_REQUEST", "The amount must be above zero.", "amount");
      }
      // Resuming starts again from the first payment whose run is not already due: payments
      // that passed while paused are not caught up.
      const resuming = b.status === "active" && before.status === "paused";
      const slot = resuming ? firstSlot(cadenceOf(before), before.tenorSeconds, c.now) : null;
      const { count } = await c.db.hedgeRule.updateMany({
        where: { id: before.id, status: before.status, nextSlotAt: before.nextSlotAt },
        data: {
          ...(b.status !== undefined ? { status: b.status } : {}),
          ...(b.name !== undefined ? { name: b.name } : {}),
          ...(b.amount !== undefined ? { amount: b.amount } : {}),
          ...(b.hedgeBps !== undefined ? { hedgeBps: b.hedgeBps } : {}),
          ...(b.maxPerRunUsdc !== undefined ? { maxPerRunUsdc: b.maxPerRunUsdc } : {}),
          ...(slot ? { nextSlotAt: slot, nextFireAt: fireAt(slot, before.tenorSeconds) } : {}),
        },
      });
      if (count === 0) {
        throw new ApiError(
          409,
          "CONFLICT",
          "The rule changed while this request ran (a run may have just fired). Read it and try again.",
        );
      }
      const after = await c.db.hedgeRule.findUniqueOrThrow({ where: { id: before.id } });
      const view = ruleView(after);
      await audit(c.db, p, "hedge_rule.updated", `hedge_rule:${after.id}`, {
        before: ruleView(before),
        after: view,
      });
      return { status: 200, body: view };
    },
  );

  r.op<unknown, { id: string }>(
    "archiveHedgeRule",
    { kind: "principal", scope: "lock" },
    async (c) => {
      const p = c.principal;
      const before = await loadRule(c.db, p, c.params.id);
      if (before.status === "archived") return { status: 200, body: ruleView(before) };
      // Rows are never deleted (certa_app has no DELETE): the rule stops and stays readable.
      const after = await c.db.hedgeRule.update({
        where: { id: before.id },
        data: { status: "archived" },
      });
      await audit(c.db, p, "hedge_rule.archived", `hedge_rule:${after.id}`, {
        before: { status: before.status },
        after: { status: "archived" },
      });
      return { status: 200, body: ruleView(after) };
    },
  );

  r.op<unknown, { id: string }, PageQuery>(
    "listHedgeRuleRuns",
    { kind: "principal", scope: "read" },
    async (c) => {
      const rule = await loadRule(c.db, c.principal, c.params.id);
      const scope = { ruleId: rule.id };
      const args = await pageArgs(c.query, (id) =>
        c.db.hedgeRuleRun.findFirst({
          where: { id, ...scope },
          select: { id: true, createdAt: true },
        }),
      );
      const rows = await c.db.hedgeRuleRun.findMany({
        ...args,
        where: { ...scope, ...args.where },
      });
      return { status: 200, body: page(rows, c.query, (x) => runView(x, rule)) };
    },
  );
}

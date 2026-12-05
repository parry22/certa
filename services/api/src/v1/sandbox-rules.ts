/**
 * Sandbox acceleration for hedge rules (2026-12-04): run a rule's next payment now, for demos,
 * instead of waiting for its schedule. The run is the schedule's own (same claim, quote and
 * lock), marked `trigger: sandbox`; the rule then moves on to the payment after. Answers
 * NOT_AVAILABLE_IN_MODE outside local runs and the sandbox, as every sandbox route does.
 */
import type { PrismaClient } from "@certa/db";
import { sandboxToolsAllowed } from "@certa/platform";
import { ApiError, wrongState } from "./errors.js";
import type { V1Router } from "./router.js";
import type { LockDeps } from "./locks.js";
import type { QuotingDeps } from "./quotes.js";
import { loadRule } from "./hedge-rules.js";
import { runNext } from "../hedge-rules/runner.js";
import { runView } from "../hedge-rules/views.js";

export interface SandboxRuleDeps {
  env: string;
  quoting: QuotingDeps | null;
  locks: LockDeps;
}

export function registerSandboxRules(r: V1Router, d: SandboxRuleDeps): void {
  r.op<unknown, { id: string }>(
    "runHedgeRuleNext",
    { kind: "principal", scope: "lock" },
    async (c) => {
      if (!sandboxToolsAllowed(d.env)) {
        throw new ApiError(
          422,
          "NOT_AVAILABLE_IN_MODE",
          "Sandbox tools exist only in the sandbox (sk_test_ keys), never with real money.",
        );
      }
      const rule = await loadRule(c.db, c.principal, c.params.id);
      if (rule.status !== "active") {
        throw wrongState(`Only an active rule can run; this one is ${rule.status}.`);
      }
      // Outside a transaction (`transaction: false`), so c.db is the client itself: the run
      // makes its own transactions, as the keeper's do.
      const db = c.db as PrismaClient;
      const run = await runNext({ db, quoting: d.quoting, locks: d.locks, now: () => c.now }, rule);
      if (!run) {
        throw new ApiError(
          409,
          "CONFLICT",
          "The schedule picked this payment up at the same moment. Read the rule's runs, or try again.",
        );
      }
      return { status: 200, body: runView(run, rule) };
    },
    // Quotes and sends on-chain: no pooled connection held meanwhile, as for POST /v1/quotes.
    // The run itself is the record: (rule, payment) is unique, so a retry never runs it twice.
    { transaction: false },
  );
}

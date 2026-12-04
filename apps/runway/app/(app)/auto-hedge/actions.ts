"use server";
/**
 * Auto-hedge: create a payroll rule for the company, pause or resume it, archive it, and (in
 * the sandbox) run its next payment now. Inputs are checked again here; errors come back in
 * plain words.
 */
import type { WeaveOS } from "@weaveos/sdk";
import { getCerta } from "../../../lib/certa";
import { findCompany } from "../../../lib/company";
import { appLimits } from "../../../lib/config";
import { attempt, fail } from "../../../lib/errors";
import { checkRuleForm, ruleRequest, type RuleFormInput } from "../../../lib/hedge-rule";
import type { ActionResult, UserError } from "../../../lib/types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_RE = /^[\x21-\x7E]{8,255}$/;

async function signedIn(): Promise<WeaveOS> {
  const certa = await getCerta();
  if (!certa) fail("NOT_SIGNED_IN", "You are signed out", "Sign in again to continue.");
  return certa;
}

function checkRuleId(id: unknown): string {
  if (typeof id !== "string" || !UUID_RE.test(id)) {
    fail("INVALID_REQUEST", "That rule id is not valid", "Expected a rule id.");
  }
  return id;
}

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};

export interface CreateRuleState {
  error?: UserError;
  /** The form field the error is about, to show it beside that field. */
  field?: keyof RuleFormInput;
  /** The new rule's id. */
  created?: string;
}

/** Create the company's monthly payroll rule. The form's key makes a double submit one rule. */
export async function createRule(_prev: CreateRuleState, form: FormData): Promise<CreateRuleState> {
  const input: RuleFormInput = {
    name: field(form, "name"),
    payroll: field(form, "payroll"),
    percent: field(form, "percent"),
    day: field(form, "day"),
    hour: field(form, "hour"),
    leadDays: field(form, "leadDays"),
  };
  const check = checkRuleForm(input, appLimits());
  if (!check.ok) {
    return {
      field: check.field,
      error: { code: "INVALID_RULE", title: "Check the rule", message: check.message },
    };
  }
  const key = field(form, "idempotencyKey");
  if (!IDEMPOTENCY_RE.test(key)) {
    return {
      error: { code: "INVALID_REQUEST", title: "Invalid request", message: "Reload the page." },
    };
  }
  const r = await attempt(async () => {
    const certa = await signedIn();
    const company = await findCompany(certa, { remember: true });
    if (!company) {
      fail("NO_COMPANY", "Set up your company first", "Rules lock for your company.");
    }
    const rule = await certa.hedgeRules.create(ruleRequest(check.draft, company.id), {
      idempotencyKey: key,
    });
    return rule.id;
  });
  return r.ok ? { created: r.data } : { error: r.error };
}

/** Pause (no more locks until resumed) or resume (from the next payment far enough away). */
export async function setRuleStatus(input: {
  ruleId: string;
  status: "active" | "paused";
}): Promise<ActionResult<{ status: string }>> {
  return attempt(async () => {
    const id = checkRuleId(input?.ruleId);
    if (input.status !== "active" && input.status !== "paused") {
      fail("INVALID_REQUEST", "Invalid request", "Pause or resume.");
    }
    const certa = await signedIn();
    const rule =
      input.status === "paused"
        ? await certa.hedgeRules.pause(id)
        : await certa.hedgeRules.resume(id);
    return { status: rule.status };
  });
}

/** Stop a rule for good. Its locks stay as they are; its runs stay readable through the API. */
export async function archiveRule(ruleId: string): Promise<ActionResult<{ status: string }>> {
  return attempt(async () => {
    const id = checkRuleId(ruleId);
    const certa = await signedIn();
    return { status: (await certa.hedgeRules.archive(id)).status };
  });
}

/** Sandbox only: run the rule's next payment now instead of waiting for its date. */
export async function runNextNow(
  ruleId: string,
): Promise<ActionResult<{ outcome: string; lockId: string | null; reason: string | null }>> {
  return attempt(async () => {
    const id = checkRuleId(ruleId);
    const certa = await signedIn();
    const run = await certa.sandbox.runHedgeRuleNext(id);
    return { outcome: run.outcome, lockId: run.lockId, reason: run.reason };
  });
}

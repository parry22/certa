"use client";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { Input, Select } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import { SubmitButton } from "../../../components/submit-button";
import {
  DEFAULT_LEAD_DAYS,
  LEAD_DAYS,
  MAX_RULE_NAME,
  checkRuleForm,
  hedgedMinor,
  moneyText,
  ordinal,
  percentText,
  type RuleFormInput,
} from "../../../lib/hedge-rule";
import type { AppLimits } from "../../../lib/types";
import { createRule, type CreateRuleState } from "./actions";

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => ({
  value: String(h),
  label: `${String(h).padStart(2, "0")}:00`,
}));

/** "Hedge 70% of my €X monthly payroll, on day N": one form, read back as a sentence. */
export function RuleForm({ limits, formKey }: { limits: AppLimits; formKey: string }) {
  const router = useRouter();
  const [state, action] = useActionState<CreateRuleState, FormData>(createRule, {});
  const [input, setInput] = useState<RuleFormInput>({
    name: "Payroll",
    payroll: "",
    percent: "70",
    day: "25",
    hour: "9",
    leadDays: String(DEFAULT_LEAD_DAYS),
  });
  useEffect(() => {
    if (state.created) router.refresh();
  }, [state.created, router]);

  const set = (k: keyof RuleFormInput) => (e: { target: { value: string } }) =>
    setInput((s) => ({ ...s, [k]: e.target.value }));
  const check = checkRuleForm(input, limits);
  const fieldError = (k: keyof RuleFormInput) =>
    state.field === k && state.error ? state.error.message : undefined;

  return (
    <form action={action} className="mt-6 flex flex-col gap-5" aria-describedby="rule-preview">
      <input type="hidden" name="idempotencyKey" value={formKey} />
      <div className="grid gap-5 sm:grid-cols-2">
        <Input
          label="Monthly payroll"
          name="payroll"
          inputMode="decimal"
          placeholder="45,000"
          suffix="EUR"
          required
          value={input.payroll}
          onChange={set("payroll")}
          error={fieldError("payroll")}
        />
        <Input
          label="Share to hedge"
          name="percent"
          inputMode="decimal"
          suffix="%"
          required
          value={input.percent}
          onChange={set("percent")}
          error={fieldError("percent")}
        />
        <Input
          label="Payday (day of the month)"
          name="day"
          type="number"
          min={1}
          max={31}
          required
          value={input.day}
          onChange={set("day")}
          error={fieldError("day")}
          hint={Number(input.day) > 28 ? "In shorter months, the last day." : undefined}
        />
        <div className="flex flex-col gap-1.5">
          <label htmlFor="rule-hour" className="eyebrow">
            Payday hour (UTC)
          </label>
          <Select
            id="rule-hour"
            name="hour"
            value={input.hour}
            onChange={(value) => set("hour")({ target: { value } })}
            options={HOUR_OPTIONS}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="rule-lead" className="eyebrow">
            Lock ahead of payday
          </label>
          <Select
            id="rule-lead"
            name="leadDays"
            value={input.leadDays}
            onChange={(value) => set("leadDays")({ target: { value } })}
            aria-invalid={state.field === "leadDays" ? true : undefined}
            options={LEAD_DAYS.map((d) => ({ value: String(d), label: `${d} days before` }))}
          />
        </div>
        <Input
          label="Name"
          name="name"
          maxLength={MAX_RULE_NAME}
          value={input.name}
          onChange={set("name")}
          error={fieldError("name")}
          hint="Each lock is labelled with this and the payday."
        />
      </div>

      <p id="rule-preview" aria-live="polite" className="text-[14px] text-ink-muted">
        {check.ok ? (
          <>
            Every month, {check.draft.tenorSeconds / 86_400} days before the{" "}
            {ordinal(check.draft.dayOfMonth)}, the rule locks{" "}
            <span className="text-ink">
              {moneyText(hedgedMinor(check.draft.amount, check.draft.hedgeBps), "EURC")}
            </span>{" "}
            ({percentText(check.draft.hedgeBps)} of the payroll) from your managed wallet, maturing
            on payday.
          </>
        ) : input.payroll ? (
          check.message
        ) : (
          "Enter the payroll to see what each month locks."
        )}
      </p>

      {state.error && !state.field ? <ErrorNote error={state.error} /> : null}
      {state.error && state.field === "leadDays" ? <ErrorNote error={state.error} /> : null}
      <div>
        <SubmitButton pendingText="Creating the rule…" disabled={!check.ok}>
          Start auto-hedging
        </SubmitButton>
      </div>
      <p className="text-[12px] text-ink-dim">
        Each lock takes a deposit and fee in USDC from the company wallet, like a lock you make by
        hand, so keep enough USDC there for each run.
      </p>
    </form>
  );
}

"use client";
import { useActionState } from "react";
import { Input } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import { SubmitButton } from "../../../components/submit-button";
import { createOrganisation, type NewOrganisationState } from "./actions";

const selectClass =
  "h-11 w-full rounded-lg border border-white/[0.12] bg-paper px-3 text-[14px] text-ink outline-none focus:border-white/40";

export function NewOrganisationForm({
  next,
  idempotencyKey,
  countries,
}: {
  next: string;
  idempotencyKey: string;
  countries: Array<[string, string]>;
}) {
  const [state, action] = useActionState<NewOrganisationState, FormData>(createOrganisation, {});
  return (
    <form action={action} className="flex flex-col gap-5">
      <input type="hidden" name="next" value={next} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <Input
        label="Company name"
        name="company"
        autoComplete="organization"
        maxLength={100}
        required
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor="org-country" className="eyebrow">
          Country
        </label>
        <select id="org-country" name="country" defaultValue="DE" className={selectClass}>
          {countries.map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {state.error ? <ErrorNote error={state.error} /> : null}
      <div>
        <SubmitButton pendingText="Setting up…">Create organisation</SubmitButton>
      </div>
    </form>
  );
}

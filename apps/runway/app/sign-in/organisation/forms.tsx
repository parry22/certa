"use client";
import { useActionState } from "react";
import { Input, Select } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import { SubmitButton } from "../../../components/submit-button";
import { createOrganisation, type NewOrganisationState } from "./actions";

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
        <Select
          id="org-country"
          name="country"
          defaultValue="DE"
          options={countries.map(([value, label]) => ({ value, label }))}
        />
      </div>
      {state.error ? <ErrorNote error={state.error} /> : null}
      <div>
        <SubmitButton pendingText="Setting up…">Create organisation</SubmitButton>
      </div>
    </form>
  );
}

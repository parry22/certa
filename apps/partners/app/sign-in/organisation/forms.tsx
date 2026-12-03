"use client";

import { useActionState } from "react";
import { Input } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import { SubmitButton } from "../../../components/submit-button";
import { createOrganisation, type NewOrganisationState } from "./actions";

export function NewOrganisationForm({
  next,
  idempotencyKey,
}: {
  next: string;
  idempotencyKey: string;
}) {
  const [state, action] = useActionState<NewOrganisationState, FormData>(createOrganisation, {
    error: null,
  });
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <Input
        label="Company name"
        name="company"
        autoComplete="organization"
        required
        maxLength={120}
        error={state.error?.field === "company" ? state.error.message : undefined}
      />
      {state.error && state.error.field !== "company" ? <ErrorNote error={state.error} /> : null}
      <div>
        <SubmitButton pending="Creating…">Create organisation</SubmitButton>
      </div>
    </form>
  );
}

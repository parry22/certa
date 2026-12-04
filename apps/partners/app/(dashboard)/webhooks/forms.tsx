"use client";

import { useActionState, useState } from "react";
import { Button, Input } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import { SecretOnce } from "../../../components/secret-once";
import { SubmitButton } from "../../../components/submit-button";
import { EVENT_TYPES } from "../../../lib/events";
import {
  createWebhook,
  deleteWebhook,
  rotateSecret,
  type DeleteState,
  type SecretState,
} from "./actions";

const NONE: SecretState = { error: null, secret: null, url: null };

export function NewWebhookForm() {
  const [state, action] = useActionState(createWebhook, NONE);
  const err = (f: string) => (state.error?.field === f ? state.error.message : undefined);
  return (
    <div className="flex flex-col gap-5">
      {state.secret ? (
        <SecretOnce label={`Signing secret for ${state.url}`} value={state.secret}>
          <p className="mt-2 text-[12px] text-ink-dim">
            Store it as CERTA_WEBHOOK_SECRET (or similar) where your endpoint runs.
          </p>
        </SecretOnce>
      ) : null}
      <form action={action} className="flex flex-col gap-4">
        <Input
          label="Endpoint URL"
          name="url"
          type="url"
          required
          placeholder="https://example.com/webhooks/weaveos"
          hint="HTTPS. Private and loopback addresses are refused."
          error={err("url")}
        />
        <Input
          label="Description (optional)"
          name="description"
          maxLength={200}
          error={err("description")}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="eyebrow mb-2">Events</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {EVENT_TYPES.map((e) => (
              <label
                key={e.type}
                className="flex items-start gap-3 rounded-lg border border-line p-3 text-[14px]"
              >
                <input
                  type="checkbox"
                  name="events"
                  value={e.type}
                  defaultChecked
                  className="mt-1 accent-white"
                />
                <span className="min-w-0">
                  <code className="font-mono-ui text-[12.5px] text-ink">{e.type}</code>
                  <span className="block text-[13px] text-ink-muted">{e.label}</span>
                </span>
              </label>
            ))}
          </div>
          {err("events") ? <p className="text-sm text-negative">{err("events")}</p> : null}
        </fieldset>
        {state.error && !["url", "events", "description"].includes(state.error.field ?? "") ? (
          <ErrorNote error={state.error} />
        ) : null}
        <div>
          <SubmitButton pending="Adding…">Add endpoint</SubmitButton>
        </div>
      </form>
    </div>
  );
}

/** Rotate and delete for one endpoint. Deleting asks once more before it happens. */
export function WebhookActions({ id }: { id: string }) {
  const [rotated, rotate] = useActionState(rotateSecret, NONE);
  const [deleted, remove] = useActionState<DeleteState, FormData>(deleteWebhook, { error: null });
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <form action={rotate}>
          <input type="hidden" name="id" value={id} />
          <SubmitButton variant="secondary" size="sm" pending="Rotating…">
            Rotate secret
          </SubmitButton>
        </form>
        {confirming ? (
          <form action={remove} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="id" value={id} />
            <span className="text-[13px] text-ink-muted">Delete this endpoint?</span>
            <SubmitButton variant="danger" size="sm" pending="Deleting…">
              Delete
            </SubmitButton>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </form>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
            Delete…
          </Button>
        )}
      </div>
      {rotated.secret ? (
        <SecretOnce label="New signing secret" value={rotated.secret}>
          <p className="mt-2 text-[12px] text-ink-dim">
            Deliveries are signed with the new secret from now on. While you update your endpoint,
            pass both secrets to constructEvent as an array.
          </p>
        </SecretOnce>
      ) : null}
      {rotated.error ? <ErrorNote error={rotated.error} /> : null}
      {deleted.error ? <ErrorNote error={deleted.error} /> : null}
    </div>
  );
}

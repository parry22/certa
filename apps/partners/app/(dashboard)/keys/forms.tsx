"use client";

import { useActionState, useState } from "react";
import { Button, Input } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import { SecretOnce } from "../../../components/secret-once";
import { SubmitButton } from "../../../components/submit-button";
import { createKey, revokeKey, type NewKeyState, type RevokeState } from "./actions";
import { KEY_SCOPES } from "./scopes";

const NONE: NewKeyState = { error: null, secret: null, name: null };

export function NewKeyForm() {
  const [state, action] = useActionState(createKey, NONE);
  const err = (f: string) => (state.error?.field === f ? state.error.message : undefined);
  return (
    <div className="flex flex-col gap-5">
      {state.secret ? (
        <SecretOnce label={`API key ${state.name ?? ""}`} value={state.secret}>
          <p className="mt-2 text-[12px] text-ink-dim">
            Store it as CERTA_API_KEY (or similar) on the server that calls the API. Never put it in
            a browser or an app.
          </p>
        </SecretOnce>
      ) : null}
      <form action={action} className="flex flex-col gap-4">
        <Input
          label="Name"
          name="name"
          required
          maxLength={100}
          placeholder="checkout-server"
          hint="Who uses it, so you know what breaks when you revoke it."
          error={err("name")}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="eyebrow mb-2">Scopes</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {KEY_SCOPES.map((k) => (
              <label
                key={k.scope}
                className="flex items-start gap-3 rounded-lg border border-line p-3 text-[14px]"
              >
                <input
                  type="checkbox"
                  name="scopes"
                  value={k.scope}
                  defaultChecked={k.scope !== "admin"}
                  className="mt-1 accent-white"
                />
                <span className="min-w-0">
                  <code className="font-mono-ui text-[12.5px] text-ink">{k.scope}</code>
                  <span className="block text-[13px] text-ink-muted">{k.label}</span>
                </span>
              </label>
            ))}
          </div>
          {err("scopes") ? <p className="text-sm text-negative">{err("scopes")}</p> : null}
        </fieldset>
        {state.error && !["name", "scopes"].includes(state.error.field ?? "") ? (
          <ErrorNote error={state.error} />
        ) : null}
        <div>
          <SubmitButton pending="Creating…">Create key</SubmitButton>
        </div>
      </form>
    </div>
  );
}

/** Revoke one key. Asks once more first: anything using the key stops working at once. */
export function RevokeKey({ id, name }: { id: string; name: string }) {
  const [state, action] = useActionState<RevokeState, FormData>(revokeKey, { error: null });
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      {confirming ? (
        <form action={action} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="id" value={id} />
          <span className="text-[13px] text-ink-muted">Revoke {name}? It stops working now.</span>
          <SubmitButton variant="danger" size="sm" pending="Revoking…">
            Revoke
          </SubmitButton>
          <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
            Keep
          </Button>
        </form>
      ) : (
        <div>
          <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
            Revoke…
          </Button>
        </div>
      )}
      {state.error ? <ErrorNote error={state.error} /> : null}
    </div>
  );
}

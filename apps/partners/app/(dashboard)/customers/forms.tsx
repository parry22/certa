"use client";

import { useActionState } from "react";
import { Input } from "@certa/ui";
import { CodeBlock } from "../../../components/code-block";
import { ErrorNote } from "../../../components/error-note";
import { SecretOnce } from "../../../components/secret-once";
import { SubmitButton } from "../../../components/submit-button";
import { formatUtc, WIDGET_UNPUBLISHED_NOTE } from "../../../lib/format";
import {
  createCustomer,
  createToken,
  fundWallet,
  startKyb,
  type FormState,
  type TokenState,
} from "./actions";

const EMPTY: FormState = { error: null, done: null };

function Feedback({ state, fields = [] }: { state: FormState; fields?: string[] }) {
  if (state.error && !fields.includes(state.error.field ?? ""))
    return <ErrorNote error={state.error} />;
  if (state.done) {
    return (
      <p role="status" className="text-[14px] text-positive">
        {state.done}
      </p>
    );
  }
  return null;
}

export function NewCustomerForm() {
  const [state, action] = useActionState(createCustomer, EMPTY);
  const err = (f: string) => (state.error?.field === f ? state.error.message : undefined);
  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2">
      <Input label="Name" name="name" required maxLength={200} error={err("name")} />
      <Input
        label="Country"
        name="country"
        required
        maxLength={2}
        placeholder="DE"
        autoCapitalize="characters"
        hint="Two-letter code."
        error={err("country")}
      />
      <Input
        label="Your reference (optional)"
        name="externalId"
        maxLength={200}
        hint="Unique in your organisation."
        error={err("externalId")}
      />
      <Input
        label="Wallet (optional)"
        name="wallet"
        placeholder="0x…"
        spellCheck={false}
        autoComplete="off"
        error={err("wallet")}
      />
      <label className="flex items-start gap-3 text-[14px] text-ink-muted sm:col-span-2">
        <input type="checkbox" name="managedWallet" defaultChecked className="mt-1 accent-white" />
        <span>
          Create a sandbox wallet held for the customer, so locks can use{" "}
          <code className="font-mono-ui text-ink">execution: managed</code> (testnet only).
        </span>
      </label>
      <div className="sm:col-span-2">
        <Feedback state={state} fields={["name", "country", "externalId", "wallet"]} />
      </div>
      <div className="sm:col-span-2">
        <SubmitButton pending="Creating…">Create customer</SubmitButton>
      </div>
    </form>
  );
}

export function KybForm({
  customerId,
  company,
  country,
  again,
}: {
  customerId: string;
  company: string;
  country: string;
  again: boolean;
}) {
  const [state, action] = useActionState(startKyb, EMPTY);
  const err = (f: string) => (state.error?.field === f ? state.error.message : undefined);
  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2">
      <input type="hidden" name="customerId" value={customerId} />
      <Input
        label="Registered company name"
        name="company"
        defaultValue={company}
        required
        error={err("company")}
      />
      <Input
        label="Country of registration"
        name="country"
        defaultValue={country}
        maxLength={2}
        required
        error={err("country")}
      />
      <div className="sm:col-span-2">
        <Feedback state={state} fields={["company", "country"]} />
      </div>
      <div className="sm:col-span-2">
        <SubmitButton variant={again ? "secondary" : "primary"} pending="Starting…">
          {again ? "Start checks again" : "Start KYB checks"}
        </SubmitButton>
      </div>
    </form>
  );
}

export function FundForm({ customerId }: { customerId: string }) {
  const [state, action] = useActionState(fundWallet, EMPTY);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="customerId" value={customerId} />
      <Feedback state={state} />
      <label className="flex items-start gap-3 text-[14px] text-ink-muted">
        <input type="checkbox" name="eurc" className="mt-1 accent-white" />
        <span>Also send test EURC (only locks where the customer delivers EURC need it).</span>
      </label>
      <div>
        <SubmitButton variant="secondary" size="sm" pending="Sending…">
          Send test funds
        </SubmitButton>
      </div>
    </form>
  );
}

const NO_TOKEN: TokenState = { error: null, token: null, expiresAt: null, snippet: null };

export function TokenForm({ customerId }: { customerId: string }) {
  const [state, action] = useActionState(createToken, NO_TOKEN);
  const err = (f: string) => (state.error?.field === f ? state.error.message : undefined);
  return (
    <div className="flex flex-col gap-5">
      <form action={action} className="grid gap-4 sm:grid-cols-2">
        <input type="hidden" name="customerId" value={customerId} />
        <Input
          label="Page origin"
          name="origin"
          required
          placeholder="https://shop.example.com"
          hint="Where the widget runs: scheme, host and port, no path."
          error={err("origin")}
        />
        <Input
          label="Lifetime (seconds)"
          name="ttlSeconds"
          inputMode="numeric"
          placeholder="900"
          hint="60 to 3600. Default 900."
          error={err("ttlSeconds")}
        />
        {state.error && !["origin", "ttlSeconds"].includes(state.error.field ?? "") ? (
          <div className="sm:col-span-2">
            <ErrorNote error={state.error} />
          </div>
        ) : null}
        <div className="sm:col-span-2">
          <SubmitButton variant="secondary" pending="Creating…">
            Create customer token
          </SubmitButton>
        </div>
      </form>
      {state.token ? (
        <div className="flex flex-col gap-4">
          <SecretOnce label="Customer token" value={state.token}>
            <p className="mt-2 text-[12px] text-ink-dim">Expires {formatUtc(state.expiresAt)}.</p>
          </SecretOnce>
          {state.snippet ? (
            <CodeBlock label="Lock button (script tag)" code={state.snippet} />
          ) : (
            <p className="text-[13px] text-ink-muted">{WIDGET_UNPUBLISHED_NOTE}</p>
          )}
          <p className="text-[13px] text-ink-muted">
            In production, create the token on your server for each page view and pass it to the
            page; never put an API key in the browser. Set{" "}
            <code className="font-mono-ui">amount</code> (USDC minor units) and{" "}
            <code className="font-mono-ui">tenor</code> (seconds) per payment.
          </p>
        </div>
      ) : null}
    </div>
  );
}

"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Input } from "@certa/ui";
import { ErrorNote } from "../../components/error-note";
import { SecretOnce } from "../../components/secret-once";
import { SubmitButton } from "../../components/submit-button";
import { signInWithKey, signUp, type SignInState, type SignUpState } from "./actions";

export function KeyForm({ next }: { next: string }) {
  const [state, action] = useActionState<SignInState, FormData>(signInWithKey, { error: null });
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />
      <Input
        label="Sandbox API key"
        name="apiKey"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder="sk_test_…"
        required
        hint="Checked against the sandbox API, then kept in an httpOnly cookie on this server for 7 days."
        error={state.error?.field === "apiKey" ? state.error.message : undefined}
      />
      {state.error && state.error.field !== "apiKey" ? <ErrorNote error={state.error} /> : null}
      <div>
        <SubmitButton pending="Checking the key…">Sign in</SubmitButton>
      </div>
    </form>
  );
}

const NO_ACCOUNT: SignUpState = { error: null, secret: null, organisationName: null };

export function SignUpForm() {
  const [state, action] = useActionState<SignUpState, FormData>(signUp, NO_ACCOUNT);
  if (state.secret) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-[14px] text-ink-muted">
          Sandbox organisation <span className="text-ink">{state.organisationName}</span> is ready,
          and you are signed in with its key.
        </p>
        <SecretOnce label="Your sandbox API key" value={state.secret} />
        <div>
          <Link href="/overview" className="fyn-pill-light">
            <span>Continue to the dashboard</span>
            <span className="fyn-chevron" aria-hidden="true">
              ›
            </span>
          </Link>
        </div>
      </div>
    );
  }
  const fieldError = (f: string) => (state.error?.field === f ? state.error.message : undefined);
  return (
    <form action={action} className="flex flex-col gap-4">
      <Input
        label="Work email"
        name="email"
        type="email"
        autoComplete="email"
        required
        error={fieldError("email")}
      />
      <Input
        label="Company"
        name="company"
        autoComplete="organization"
        required
        maxLength={120}
        error={fieldError("company")}
      />
      {state.error && !state.error.field ? <ErrorNote error={state.error} /> : null}
      <div>
        <SubmitButton variant="secondary" pending="Creating…">
          Create a sandbox account
        </SubmitButton>
      </div>
      <p className="text-[12px] leading-relaxed text-ink-dim">
        Sandbox only: test tokens on Arc testnet, no real money. At most 5 sign-ups an hour from one
        address.
      </p>
    </form>
  );
}

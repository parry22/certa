"use client";

import { useActionState } from "react";
import { Button, Input } from "@certa/ui";
import { signIn, type SignInState } from "./actions";

const INITIAL: SignInState = { error: null, name: "" };

export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(signIn, INITIAL);
  return (
    <form action={action} className="flex flex-col gap-5" noValidate>
      <input type="hidden" name="next" value={next} />
      <Input
        label="Your name"
        name="name"
        autoComplete="name"
        defaultValue={state.name}
        hint="Recorded as the reviewer on every run you sign off."
        required
        maxLength={200}
      />
      <Input
        label="Admin token"
        name="token"
        type="password"
        autoComplete="off"
        spellCheck={false}
        hint="ADMIN_API_TOKEN for this environment. Kept in a secure cookie for 12 hours."
        required
      />
      {state.error ? (
        <p role="alert" className="text-sm leading-relaxed text-negative">
          {state.error}
        </p>
      ) : null}
      <Button type="submit" size="lg" disabled={pending} className="w-full">
        {pending ? "Checking the token…" : "Sign in"}
      </Button>
    </form>
  );
}

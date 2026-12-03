"use client";

import { useActionState, useRef } from "react";
import { Button, Input } from "@certa/ui";
import { joinWaitlist, type WaitlistState } from "./actions";

const VOLUMES = ["Under $250K", "$250K–$1M", "$1M–$10M", "Over $10M"];
const initial: WaitlistState = { status: "idle" };

/** A random key; crypto.randomUUID needs a secure context, getRandomValues does not. */
function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === "function" && window.isSecureContext) {
    return crypto.randomUUID();
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function WaitlistForm() {
  const [state, action, pending] = useActionState(joinWaitlist, initial);
  // One Idempotency-Key per submission: a retry of the same details reuses it, so the API
  // never records the request twice; changed details make a new submission with a new key.
  const submission = useRef<{ details: string; key: string } | null>(null);

  function submit(form: FormData) {
    const details = JSON.stringify(
      ["email", "company", "volume"].map((name) => String(form.get(name) ?? "").trim()),
    );
    if (submission.current?.details !== details) {
      submission.current = { details, key: newIdempotencyKey() };
    }
    form.set("idempotencyKey", submission.current.key);
    action(form);
  }

  if (state.status === "ok") {
    return (
      <div role="status" className="fyn-card rounded-card p-6">
        <p className="text-[15px] text-ink">You are on the list.</p>
        <p className="mt-2 text-[14px] text-ink-muted">
          {state.message ?? "Your request is saved for when the pool opens on mainnet."}
        </p>
      </div>
    );
  }

  return (
    <form
      action={submit}
      className="fyn-card rounded-card flex flex-col gap-5 p-6 sm:p-7"
      noValidate
    >
      <Input
        label="Work email"
        name="email"
        type="email"
        autoComplete="email"
        required
        maxLength={254}
        placeholder="you@company.com"
        {...(state.field === "email" && state.message ? { error: state.message } : {})}
      />
      <Input
        label="Company (optional)"
        name="company"
        autoComplete="organization"
        maxLength={200}
        {...(state.field === "company" && state.message ? { error: state.message } : {})}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor="volume" className="eyebrow">
          Capital you might deposit (optional)
        </label>
        <select
          id="volume"
          name="volume"
          defaultValue=""
          className="h-11 rounded-lg border border-white/[0.12] bg-paper px-3 text-[14px] text-ink outline-none focus:border-white/40"
        >
          <option value="">Prefer not to say</option>
          {VOLUMES.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </div>
      {/* Bots fill every field; people never see this one. */}
      <div aria-hidden="true" className="hidden">
        <label htmlFor="website">Website</label>
        <input id="website" name="website" tabIndex={-1} autoComplete="off" />
      </div>
      {state.status === "error" && !state.field ? (
        <p role="alert" className="text-sm text-negative">
          {state.message}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" disabled={pending}>
          {pending ? "Sending…" : "Join the mainnet waitlist"}
        </Button>
        <p className="text-[12px] text-ink-dim">We use your email only for the pool waitlist.</p>
      </div>
    </form>
  );
}

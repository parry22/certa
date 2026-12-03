"use client";

import { useId, useState, type FormEvent } from "react";
import { track } from "../lib/analytics";

type State =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "done"; key: string; organisationId: string }
  | { kind: "error"; message: string };

/** Calls POST /v1/sandbox/signup. The key is shown once and kept only in this tab. */
export function SignupForm({ apiUrl }: { apiUrl: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [copied, setCopied] = useState(false);
  const emailId = useId();
  const orgId = useId();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setState({ kind: "busy" });
    track("signup_started");
    try {
      const res = await fetch(`${apiUrl}/v1/sandbox/signup`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({
          email: String(form.get("email")),
          ...(form.get("organisationName")
            ? { organisationName: String(form.get("organisationName")) }
            : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        message?: string;
        organisationId?: string;
        apiKey?: { secret?: string };
      };
      if (!res.ok || !body.apiKey?.secret) {
        setState({ kind: "error", message: body.message ?? `The sandbox answered ${res.status}.` });
        return;
      }
      setState({ kind: "done", key: body.apiKey.secret, organisationId: body.organisationId! });
      track("sandbox_key_created");
    } catch {
      setState({ kind: "error", message: "Could not reach the sandbox API. Try again shortly." });
    }
  }

  if (state.kind === "done") {
    return (
      <div className="mt-6 rounded-lg border border-line bg-surface p-5" role="status">
        <h2 className="text-[17px] font-medium">Your sandbox key</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Copy it now: it is shown once. It works only in the sandbox.
        </p>
        <pre className="code mt-3 break-all whitespace-pre-wrap">
          <code>{state.key}</code>
        </pre>
        <button
          type="button"
          className="mt-3 rounded-control border border-line px-3 py-1.5 text-sm"
          onClick={() => {
            void navigator.clipboard.writeText(state.key).then(() => setCopied(true));
          }}
        >
          {copied ? "Copied" : "Copy key"}
        </button>
        <p className="mt-4 text-sm">
          Organisation <code>{state.organisationId}</code>. Next:{" "}
          <a className="underline" href="/quickstart">
            run the Quickstart
          </a>
          .
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-6 grid max-w-md gap-4">
      <div className="grid gap-1">
        <label htmlFor={emailId} className="text-sm font-medium">
          Work email
        </label>
        <input
          id={emailId}
          name="email"
          type="email"
          required
          autoComplete="email"
          maxLength={254}
          className="rounded-control border border-line bg-surface px-3 py-2"
        />
      </div>
      <div className="grid gap-1">
        <label htmlFor={orgId} className="text-sm font-medium">
          Organisation name <span className="text-ink-muted">(optional)</span>
        </label>
        <input
          id={orgId}
          name="organisationName"
          maxLength={100}
          autoComplete="organization"
          className="rounded-control border border-line bg-surface px-3 py-2"
        />
      </div>
      <button
        type="submit"
        disabled={state.kind === "busy"}
        className="fyn-pill-light disabled:opacity-60"
      >
        {state.kind === "busy" ? "Creating…" : "Create sandbox key"}
      </button>
      {state.kind === "error" ? (
        <p role="alert" className="text-sm text-negative">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

"use client";

import { useActionState } from "react";
import { Button } from "@certa/ui";
import { runNow, type RunNowState } from "./actions";

const INITIAL: RunNowState = { error: null, job: null };

/** Queues an on-demand reconciliation run (it also runs on its own once a UTC day). */
export function RunNowForm() {
  const [state, action, pending] = useActionState(runNow, INITIAL);
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Queuing…" : "Run reconciliation now"}
      </Button>
      {state.job ? (
        <p role="status" className="text-sm text-ink-muted">
          Run queued (job {state.job}). Reload in a minute: a run with mismatches appears below.
        </p>
      ) : null}
      {state.error ? (
        <p role="alert" className="text-sm leading-relaxed text-negative">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}

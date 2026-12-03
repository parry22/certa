"use client";

import { useActionState, useId, useState } from "react";
import { Button } from "@certa/ui";
import { markReviewed, type ReviewState } from "./actions";

const INITIAL: ReviewState = { error: null };

export function ReviewForm({ runId, actor }: { runId: string; actor: string }) {
  const [state, action, pending] = useActionState(markReviewed, INITIAL);
  const [reason, setReason] = useState("");
  const id = useId();
  const short = reason.trim().length < 10;

  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="runId" value={runId} />
      <label htmlFor={`${id}-reason`} className="eyebrow">
        Review note (required)
      </label>
      <textarea
        id={`${id}-reason`}
        name="reason"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        rows={3}
        maxLength={2000}
        aria-describedby={`${id}-hint${state.error ? ` ${id}-error` : ""}`}
        aria-invalid={state.error ? true : undefined}
        placeholder="What caused the mismatch, and why it is safe to close."
        className="w-full resize-y rounded-lg border border-white/[0.12] bg-paper px-3.5 py-3 text-[14px] leading-relaxed text-ink outline-none transition-colors placeholder:text-ink-dim focus:border-white/40"
      />
      <p id={`${id}-hint`} className="text-sm text-ink-muted">
        At least 10 characters. Kept in the audit log with your name ({actor}).
      </p>
      {state.error ? (
        <p id={`${id}-error`} role="alert" className="text-sm leading-relaxed text-negative">
          {state.error}
        </p>
      ) : null}
      <div>
        <Button type="submit" disabled={pending || short}>
          {pending ? "Recording…" : "Mark reviewed"}
        </Button>
      </div>
    </form>
  );
}

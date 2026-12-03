"use client";

import { useActionState } from "react";
import { ErrorNote } from "../../../components/error-note";
import { SubmitButton } from "../../../components/submit-button";
import { replayEvent, type ReplayState } from "./actions";

export function ReplayButton({ id }: { id: string }) {
  const [state, action] = useActionState<ReplayState, FormData>(replayEvent, {
    error: null,
    done: false,
  });
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant="secondary" size="sm" pending="Replaying…">
          Replay
        </SubmitButton>
        {state.done ? (
          <span role="status" className="text-[13px] text-positive">
            Queued for delivery to your subscribed endpoints.
          </span>
        ) : null}
      </div>
      {state.error ? <ErrorNote error={state.error} /> : null}
    </form>
  );
}

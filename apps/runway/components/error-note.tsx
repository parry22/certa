import type { UserError } from "../lib/types";

/** An error in plain words: what happened, the API's message, and what to do next. */
export function ErrorNote({ error, className }: { error: UserError; className?: string }) {
  return (
    <div
      role="alert"
      className={`rounded-control border border-negative/30 bg-negative/10 px-4 py-3 text-[14px] ${className ?? ""}`}
    >
      <p className="font-medium text-ink">{error.title}</p>
      <p className="mt-1 text-ink-muted">{error.message}</p>
      {error.hint ? <p className="mt-1 text-ink-muted">{error.hint}</p> : null}
      <p className="font-mono-ui mt-2 text-[11px] break-all text-ink-dim">
        {error.code}
        {error.requestId ? ` · ${error.requestId}` : ""}
      </p>
    </div>
  );
}

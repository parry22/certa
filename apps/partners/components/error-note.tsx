import type { UiError } from "../lib/errors";

/** An API or form error in plain language: what happened, what to do, and the request id. */
export function ErrorNote({ error }: { error: UiError }) {
  return (
    <div
      role="alert"
      className="rounded-card border border-negative/30 bg-negative/10 p-4 text-[14px] leading-relaxed"
    >
      <p className="font-medium text-negative">{error.title}</p>
      <p className="mt-1 text-ink">{error.message}</p>
      {error.hint ? <p className="mt-1 text-ink-muted">{error.hint}</p> : null}
      {error.field || error.requestId || error.docsUrl ? (
        <p className="font-mono-ui mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-dim">
          {error.field ? <span>field: {error.field}</span> : null}
          {error.requestId ? <span className="break-all">request: {error.requestId}</span> : null}
          {error.docsUrl ? (
            <a href={error.docsUrl} className="underline underline-offset-2 hover:text-ink">
              {error.code}
            </a>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

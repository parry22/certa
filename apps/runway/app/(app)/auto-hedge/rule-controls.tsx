"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import type { UserError } from "../../../lib/types";
import { archiveRule, runNextNow, setRuleStatus } from "./actions";

/** Pause or resume a rule, run its next payment now (sandbox), or archive it. */
export function RuleControls({
  ruleId,
  name,
  status,
}: {
  ruleId: string;
  name: string;
  status: "active" | "paused";
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<UserError | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const run = (fn: () => Promise<{ ok: true; data: unknown } | { ok: false; error: UserError }>) =>
    start(async () => {
      setError(null);
      setNote(null);
      const r = await fn();
      if (!r.ok) setError(r.error);
      router.refresh();
    });

  return (
    <div className="mt-5">
      <div className="flex flex-wrap gap-3">
        {status === "active" ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={pending}
            aria-label={`Pause ${name}`}
            onClick={() => run(() => setRuleStatus({ ruleId, status: "paused" }))}
          >
            Pause
          </Button>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            disabled={pending}
            aria-label={`Resume ${name}`}
            onClick={() => run(() => setRuleStatus({ ruleId, status: "active" }))}
          >
            Resume
          </Button>
        )}
        {status === "active" ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={pending}
            aria-label={`Run next payment now: ${name}`}
            onClick={() =>
              run(async () => {
                const r = await runNextNow(ruleId);
                if (r.ok) {
                  setNote(
                    r.data.outcome === "ok"
                      ? "Locked the next payment. The lock confirms on-chain in a few seconds."
                      : r.data.outcome === "running"
                        ? "Still working on it; this page refreshes until it is done."
                        : `Not locked: ${r.data.reason ?? r.data.outcome}.`,
                  );
                }
                return r;
              })
            }
          >
            Run next payment now
          </Button>
        ) : null}
        {confirmArchive ? (
          <>
            <Button
              size="sm"
              variant="danger"
              disabled={pending}
              onClick={() => run(() => archiveRule(ruleId))}
            >
              Yes, stop for good
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmArchive(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            aria-label={`Archive ${name}`}
            onClick={() => setConfirmArchive(true)}
          >
            Archive
          </Button>
        )}
      </div>
      {confirmArchive ? (
        <p className="mt-2 text-[13px] text-ink-muted" role="status">
          Archiving stops the rule for good. Locks it already made stay as they are.
        </p>
      ) : null}
      {note ? (
        <p className="mt-3 text-[13px] text-ink-muted" role="status">
          {note}
        </p>
      ) : null}
      {error ? <ErrorNote className="mt-3" error={error} /> : null}
    </div>
  );
}

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { money, type AssetCode } from "@certa/money";
import { Badge, Money, Table, type Column } from "@certa/ui";
import { Notice } from "../../../components/notice";
import { listUnreviewedRuns } from "../../../lib/admin-api";
import { formatCount, formatDateTime, minorDifference, minorMoney } from "../../../lib/format";
import { describeMismatch } from "../../../lib/mismatch";
import { confirmedReview } from "../../../lib/review";
import { EXPIRED_PATH, requireSession } from "../../../lib/session";
import type { Mismatch, ReconciliationRun } from "../../../lib/types";
import { ReviewForm } from "./review-form";
import { RunNowForm } from "./run-now-form";

export const metadata: Metadata = { title: "Reconciliation" };

function Value({ from, value, unit }: { from: string; value: string; unit: AssetCode | null }) {
  const amount = unit ? minorMoney(value, unit) : null;
  return (
    <div className="min-w-[9rem]">
      <p className="eyebrow">{from}</p>
      {amount ? (
        <>
          <Money value={amount} display="code" className="mt-0.5 block text-ink" />
          <span className="font-mono-ui block text-[12px] text-ink-dim">{value} minor units</span>
        </>
      ) : (
        <span className="mt-0.5 block break-words text-ink">{value}</span>
      )}
    </div>
  );
}

function Difference({ m }: { m: Mismatch }) {
  const unit = describeMismatch(m).unit;
  const diff = unit ? minorDifference(m.expected, m.actual) : null;
  if (unit === null || diff === null) return <span className="text-ink-dim">—</span>;
  return (
    <div className="min-w-[8rem]">
      <Money value={money(diff, unit)} display="code" className="block text-ink" />
      <span className="font-mono-ui block text-[12px] text-ink-dim">
        {diff > 0n ? "+" : ""}
        {diff.toString()} minor
      </span>
    </div>
  );
}

const columns: Column<Mismatch>[] = [
  {
    key: "check",
    header: "Check",
    cell: (m) => {
      const v = describeMismatch(m);
      return (
        <div className="min-w-[13rem] max-w-[18rem]">
          <p className="font-medium text-ink">{v.check}</p>
          <p className="mt-0.5 text-[13px] leading-snug text-ink-muted">{v.explain}</p>
        </div>
      );
    },
  },
  {
    key: "subject",
    header: "Subject · field",
    cell: (m) => (
      <div className="min-w-[10rem] max-w-[16rem]">
        <code className="font-mono-ui block text-[12px] break-all text-ink">{m.subject}</code>
        <span className="font-mono-ui mt-0.5 block text-[12px] text-ink-muted">{m.field}</span>
      </div>
    ),
  },
  {
    key: "expected",
    header: "One side says",
    cell: (m) => {
      const v = describeMismatch(m);
      return <Value from={v.expectedFrom} value={m.expected} unit={v.unit} />;
    },
  },
  {
    key: "actual",
    header: "The other says",
    cell: (m) => {
      const v = describeMismatch(m);
      return <Value from={v.actualFrom} value={m.actual} unit={v.unit} />;
    },
  },
  { key: "diff", header: "Difference", cell: (m) => <Difference m={m} />, numeric: true },
];

function Run({ run, actor }: { run: ReconciliationRun; actor: string }) {
  const n = run.mismatches.length;
  return (
    <article aria-labelledby={`run-${run.id}`} className="fyn-card min-w-0 rounded-card p-5 sm:p-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="eyebrow">Run</p>
          <h2 id={`run-${run.id}`} className="font-mono-ui mt-1 text-[14px] break-all text-ink">
            {run.id}
          </h2>
        </div>
        <Badge tone="negative">
          {formatCount(n)} mismatch{n === 1 ? "" : "es"}
        </Badge>
      </header>
      <dl className="mt-4 grid grid-cols-1 gap-x-8 gap-y-3 text-[14px] sm:grid-cols-3">
        <div>
          <dt className="eyebrow">Finished</dt>
          <dd className="mt-0.5 text-ink">{formatDateTime(run.finishedAt)}</dd>
        </div>
        <div>
          <dt className="eyebrow">Checked</dt>
          <dd className="mt-0.5 text-ink">
            {formatCount(run.checked.locks)} locks · {formatCount(run.checked.pairs)} pairs ·{" "}
            {formatCount(run.checked.venues)} venues
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="eyebrow">Risk event</dt>
          <dd className="font-mono-ui mt-0.5 text-[13px] break-all text-ink">
            {run.riskEventId ?? "—"}
          </dd>
        </div>
      </dl>
      <div className="mt-5">
        <Table
          columns={columns}
          rows={run.mismatches}
          rowKey={(m) => `${m.kind}:${m.subject}:${m.field}`}
          caption={`Mismatches in run ${run.id}`}
          empty="This run recorded no mismatches."
        />
      </div>
      <div className="mt-6 border-t border-line pt-5">
        <ReviewForm runId={run.id} actor={actor} />
      </div>
    </article>
  );
}

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token, actor } = await requireSession();
  const sp = await searchParams;
  const res = await listUnreviewedRuns(token);
  if (!res.ok && res.error.reason === "unauthorized") redirect(EXPIRED_PATH);
  const reviewed = confirmedReview(sp.reviewed, res.ok ? res.data : null);

  return (
    <div className="flex flex-col gap-8">
      <section className="fyn-enter-1 max-w-3xl">
        <span className="eyebrow">Reconciliation</span>
        <h1 className="fyn-h2 mt-4 text-ink">Unreviewed runs</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-muted">
          Each run compares the chain, the database and the hedging venues. A run with any mismatch
          opened a hard risk event and paused new locks. Find the cause, then mark the run reviewed
          with a note.
        </p>
        <div className="mt-5">
          <RunNowForm />
        </div>
      </section>

      <Notice tone="caution" title="Reviewing never unpauses.">
        Marking a run reviewed closes its risk event and records your note in the audit log. New
        locks stay paused until an ADMIN unpauses RiskManager on-chain (the multisig).
      </Notice>

      {reviewed ? (
        <Notice tone="positive" title="Run marked reviewed.">
          <span className="font-mono-ui break-all">{reviewed}</span>: the risk event is closed. New
          locks stay paused until ADMIN unpauses RiskManager on-chain.
        </Notice>
      ) : null}

      {!res.ok ? (
        <Notice tone="negative" title="Could not load the runs.">
          {res.error.message}
        </Notice>
      ) : res.data.length === 0 ? (
        <div className="fyn-card rounded-card px-6 py-12 text-center">
          <p className="text-ink">Nothing to review.</p>
          <p className="mt-1 text-[14px] text-ink-muted">
            Every reconciliation run with mismatches has been reviewed.
          </p>
        </div>
      ) : (
        <div className="fyn-enter-2 flex flex-col gap-6">
          {res.data.map((run) => (
            <Run key={run.id} run={run} actor={actor} />
          ))}
        </div>
      )}
    </div>
  );
}

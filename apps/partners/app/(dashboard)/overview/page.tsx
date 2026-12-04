import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { fromMinorString, money } from "@certa/money";
import { Money, Table } from "@certa/ui";
import type { Lock } from "@certa-fx/sdk";
import { ErrorNote } from "../../../components/error-note";
import { PageHead, Section } from "../../../components/page-head";
import { LockStatusBadge, lockStatusLabel, LOCK_STATUSES } from "../../../components/status";
import { call, collect, requireSession, sessionMode } from "../../../lib/certa";
import { FACTS } from "../../../lib/facts";
import { formatUtc, legs, markupEarnedNote, summariseLocks } from "../../../lib/format";

export const metadata: Metadata = { title: "Overview" };

function Stat({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div className="fyn-card min-w-0 rounded-card p-5">
      <p className="eyebrow">{label}</p>
      <p className="tabular mt-3 text-2xl tracking-[-0.03em] text-ink">{value}</p>
      {note ? <p className="mt-1 text-[12px] text-ink-dim">{note}</p> : null}
    </div>
  );
}

export default async function Overview() {
  const s = await requireSession();
  const { certa } = s;
  const [limits, customers, locks] = await Promise.all([
    call(() => certa.limits.get()),
    call(() => collect((p) => certa.customers.list(p))),
    call(() => collect((p) => certa.locks.list(p))),
  ]);
  const summary = locks.ok ? summariseLocks(locks.data.items) : null;
  const recent: Lock[] = locks.ok ? locks.data.items.slice(0, 5) : [];
  const atLeast = (complete: boolean) => (complete ? "" : "at least ");

  return (
    <>
      <PageHead eyebrow="Overview" title={`Your ${FACTS.name} sandbox`}>
        <p>
          Mode:{" "}
          <span className="text-ink">
            {sessionMode(s) === "test" ? "sandbox (test mode, Arc testnet)" : "live"}
          </span>
          .{" "}
          {s.kind === "key" ? (
            <>
              Key <code className="font-mono-ui text-ink">{s.key.prefix}…</code>.
            </>
          ) : (
            <>
              Organisation <span className="text-ink">{s.organisation.name}</span>, signed in as{" "}
              {s.email} ({s.organisation.role}).
            </>
          )}
        </p>
      </PageHead>

      {limits.ok ? null : <ErrorNote error={limits.error} />}
      {customers.ok ? null : <ErrorNote error={customers.error} />}
      {locks.ok ? null : <ErrorNote error={locks.error} />}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Markup earned"
          value={
            summary ? <Money value={money(summary.markupMinor, "USDC")} display="code" /> : "—"
          }
          note={markupEarnedNote(locks.ok ? locks.data.complete : true)}
        />
        <Stat
          label="Customers"
          value={customers.ok ? customers.data.items.length : "—"}
          {...(customers.ok && !customers.data.complete ? { note: "At least this many." } : {})}
        />
        <Stat
          label="Locks"
          value={summary ? summary.total : "—"}
          {...(locks.ok
            ? { note: `${atLeast(locks.data.complete)}${summary?.byStatus.active ?? 0} active` }
            : {})}
        />
        <Stat
          label="Left to lock"
          value={
            limits.ok ? (
              <Money value={fromMinorString(limits.data.remaining, "USDC")} display="code" />
            ) : (
              "—"
            )
          }
          note="By the tightest of your limits."
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Limits">
          {limits.ok ? (
            <dl className="text-[14px]">
              {[
                ["Largest single lock", limits.data.perLock],
                ["Still available", limits.data.remaining],
                ...(limits.data.open !== undefined
                  ? [["Open (active locks)", limits.data.open]]
                  : []),
              ].map(([label, v]) => (
                <div
                  key={label}
                  className="flex justify-between gap-4 border-b border-line py-3 last:border-0"
                >
                  <dt className="text-ink-muted">{label}</dt>
                  <dd className="tabular text-ink">
                    <Money value={fromMinorString(v!, "USDC")} display="code" />
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-[14px] text-ink-muted">Limits could not be loaded.</p>
          )}
        </Section>
        <Section title="Locks by status">
          {summary ? (
            <ul className="grid grid-cols-2 gap-3 text-[14px] sm:grid-cols-3">
              {LOCK_STATUSES.map((s) => (
                <li key={s}>
                  <Link
                    href={`/locks?status=${s}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 hover:border-line-strong"
                  >
                    <span className="text-ink-muted">{lockStatusLabel(s)}</span>
                    <span className="tabular text-ink">{summary.byStatus[s] ?? 0}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[14px] text-ink-muted">Locks could not be loaded.</p>
          )}
        </Section>
      </div>

      <Section
        title="Recent locks"
        aside={
          <div className="flex gap-3">
            <Link href="/quote" className="fyn-pill-light h-9 px-4 text-[13px]">
              New quote
            </Link>
            <Link href="/locks" className="fyn-pill-dark h-9 px-4 text-[13px]">
              All locks
            </Link>
          </div>
        }
      >
        <Table
          caption="The five latest locks"
          rows={recent}
          rowKey={(l) => l.id}
          empty={
            <>
              No locks yet.{" "}
              <Link href="/customers" className="underline">
                Add a customer
              </Link>
              , then quote.
            </>
          }
          columns={[
            {
              key: "created",
              header: "Created",
              cell: (l) => (
                <Link href={`/locks/${l.id}`} className="underline-offset-2 hover:underline">
                  {formatUtc(l.createdAt)}
                </Link>
              ),
            },
            { key: "status", header: "Status", cell: (l) => <LockStatusBadge status={l.status} /> },
            {
              key: "receives",
              header: "Customer receives",
              numeric: true,
              cell: (l) => (
                <Money
                  value={fromMinorString(l.receiveAmount, legs(l.side).receive)}
                  display="code"
                />
              ),
            },
            {
              key: "markup",
              header: "Your markup",
              numeric: true,
              cell: (l) => (
                <Money value={fromMinorString(l.partnerMarkup, "USDC")} display="code" />
              ),
            },
          ]}
        />
      </Section>
    </>
  );
}

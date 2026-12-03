"use client";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { Button, Input, Money } from "@certa/ui";
import { lockQuote, requestQuote } from "../../actions";
import { ErrorNote } from "../../../components/error-note";
import { LocalTime } from "../../../components/local-time";
import { skewOf, useCountdown } from "../../../components/use-countdown";
import { eurc, rateText, receiveMoney, usdc } from "../../../lib/format";
import {
  MAX_ROWS,
  deriveLockKey,
  formatDate,
  generateMonthly,
  isUnknownOutcomeCode,
  retryPlan,
  rowReference,
  scheduleTotals,
  validateRows,
  type RowState,
  type ScheduleRow,
} from "../../../lib/schedule";
import type { AppLimits, QuoteView, Side, UserError } from "../../../lib/types";

interface Run {
  quote: QuoteView | null;
  skew: number;
  /** Requotes after a definite refusal; part of the row's idempotency key. */
  generation: number;
  state: RowState;
  error?: UserError;
}

type Phase = "edit" | "quoting" | "review" | "locking" | "done";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const pad = (n: number) => String(n).padStart(2, "0");
const idle = (): Run => ({ quote: null, skew: 0, generation: 0, state: { kind: "idle" } });
const fieldClass =
  "h-11 w-full rounded-lg border border-white/[0.12] bg-paper px-3 text-[14px] text-ink outline-none focus:border-white/40";

function toEpochMs(date: string, hour: number): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y ?? 0, (m ?? 1) - 1, d ?? 1, hour).getTime();
}

function todayLocal(): string {
  const n = new Date();
  return formatDate(n.getFullYear(), n.getMonth() + 1, n.getDate());
}

let keySeq = 0;
const rowKey = () => `row-${Date.now().toString(36)}-${(keySeq++).toString(36)}`;

export function ScheduleBuilder({
  limits,
  balanceUsdc,
}: {
  limits: AppLimits;
  balanceUsdc: string | null;
}) {
  const [batchId, setBatchId] = useState(() => crypto.randomUUID());
  const [side, setSide] = useState<Side>("sell_base");
  const [rows, setRows] = useState<ScheduleRow[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [phase, setPhase] = useState<Phase>("edit");
  const [progress, setProgress] = useState("");
  const [problems, setProblems] = useState<string[][]>([]);
  const [, start] = useTransition();

  // Generator
  const [gDay, setGDay] = useState("25");
  const [gMonths, setGMonths] = useState("3");
  const [gAmount, setGAmount] = useState("");
  const [gHour, setGHour] = useState(9);
  const [gLabel, setGLabel] = useState("Payroll");
  const [gError, setGError] = useState<string | null>(null);

  const editable = phase === "edit";
  const quoted = runs.flatMap((r) => (r.quote ? [r.quote] : []));
  const totals = scheduleTotals(quoted);
  const openQuotes = runs.filter((r) => r.state.kind === "quoted" && r.quote);
  const firstExpiry = openQuotes.reduce<{ at: string; skew: number } | null>((min, r) => {
    const at = r.quote!.expiresAt;
    return !min || Date.parse(at) < Date.parse(min.at) ? { at, skew: r.skew } : min;
  }, null);
  const left = useCountdown(firstExpiry?.at ?? null, firstExpiry?.skew ?? 0);
  const upfrontOpen = scheduleTotals(openQuotes.map((r) => r.quote!)).upfront;
  const short = balanceUsdc !== null && openQuotes.length > 0 && BigInt(balanceUsdc) < upfrontOpen;

  function setRow(i: number, patch: Partial<ScheduleRow>) {
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    setProblems([]);
  }

  function addRow() {
    if (rows.length >= MAX_ROWS) return;
    setRows((rs) => [...rs, { key: rowKey(), date: "", hour: 9, amount: "", label: "" }]);
    setRuns((rs) => [...rs, idle()]);
  }

  function removeRow(i: number) {
    setRows((rs) => rs.filter((_, j) => j !== i));
    setRuns((rs) => rs.filter((_, j) => j !== i));
    setProblems([]);
  }

  function generate() {
    setGError(null);
    try {
      const generated = generateMonthly(
        {
          today: todayLocal(),
          day: Number(gDay),
          months: Number(gMonths),
          amount: gAmount,
          hour: gHour,
          label: gLabel,
        },
        () => rowKey(),
      );
      const all = [...rows, ...generated].slice(0, MAX_ROWS);
      setRows(all);
      setRuns(all.map((_, i) => runs[i] ?? idle()));
      setProblems([]);
    } catch (e) {
      setGError(e instanceof Error ? e.message : String(e));
    }
  }

  async function quoteRow(row: ScheduleRow, generation: number): Promise<Run> {
    const r = await requestQuote({
      side,
      amount: row.amount,
      maturity: new Date(toEpochMs(row.date, row.hour)).toISOString(),
    });
    return r.ok
      ? { quote: r.data, skew: skewOf(r.data.serverNow), generation, state: { kind: "quoted" } }
      : {
          quote: null,
          skew: 0,
          generation,
          state: { kind: "failed", code: r.error.code, unknown: false },
          error: r.error,
        };
  }

  function quoteAll() {
    const checks = validateRows(rows, {
      maxPerLockMinor: BigInt(limits.maxPerLockUsdcMinor),
      minTenorSeconds: limits.minTenorSeconds,
      maxTenorSeconds: limits.maxTenorSeconds,
      nowMs: Date.now(),
      toEpochMs,
    });
    setProblems(checks);
    if (rows.length === 0 || checks.some((c) => c.length > 0)) return;
    setPhase("quoting");
    start(async () => {
      const next: Run[] = rows.map(() => idle());
      for (const [i, row] of rows.entries()) {
        setProgress(`Quoting row ${i + 1} of ${rows.length}…`);
        next[i] = await quoteRow(row, 0);
        setRuns([...next]);
      }
      setProgress("");
      setPhase("review");
    });
  }

  /** Send one row's lock with its derived key; never requotes. */
  async function lockRow(i: number, run: Run): Promise<Run> {
    if (!run.quote) return run;
    const expired = Date.parse(run.quote.expiresAt) <= Date.now() + run.skew;
    // A quote that expired before we sent anything: nothing was locked, so it is a definite
    // failure (requote). An unknown outcome is always resent, even after expiry, to learn it.
    if (run.state.kind === "quoted" && expired) {
      return {
        ...run,
        state: { kind: "failed", code: "QUOTE_EXPIRED", unknown: false },
        error: {
          code: "QUOTE_EXPIRED",
          title: "The quote expired before this row was sent",
          message: "Nothing was locked for this row.",
          hint: "Retry failed rows to requote it.",
        },
      };
    }
    const reference = rowReference(rows[i]?.label ?? "");
    const r = await lockQuote({
      quoteId: run.quote.id,
      idempotencyKey: deriveLockKey(batchId, i, run.generation),
      ...(reference !== undefined ? { reference } : {}),
    });
    if (r.ok) return { ...run, state: { kind: "locked", lockId: r.data.id }, error: undefined };
    return {
      ...run,
      state: { kind: "failed", code: r.error.code, unknown: isUnknownOutcomeCode(r.error.code) },
      error: r.error,
    };
  }

  function lockAll(indexes: number[]) {
    setPhase("locking");
    start(async () => {
      const next = [...runs];
      for (const [n, i] of indexes.entries()) {
        setProgress(`Locking row ${i + 1} (${n + 1} of ${indexes.length})…`);
        next[i] = await lockRow(i, next[i]!);
        setRuns([...next]);
      }
      setProgress("");
      setPhase("done");
    });
  }

  function retryFailed() {
    const plan = retryPlan(runs.map((r) => r.state));
    setPhase("locking");
    start(async () => {
      const next = [...runs];
      for (const i of plan.resend) {
        setProgress(`Checking row ${i + 1} with its first key…`);
        next[i] = await lockRow(i, next[i]!);
        setRuns([...next]);
      }
      for (const i of plan.requote) {
        setProgress(`Requoting row ${i + 1}…`);
        next[i] = await quoteRow(rows[i]!, next[i]!.generation + 1);
        setRuns([...next]);
      }
      setProgress("");
      setPhase(plan.requote.length > 0 ? "review" : "done");
    });
  }

  function reset() {
    setBatchId(crypto.randomUUID());
    setRows([]);
    setRuns([]);
    setProblems([]);
    setPhase("edit");
  }

  function backToEdit() {
    setRuns(rows.map(() => idle()));
    setBatchId(crypto.randomUUID());
    setPhase("edit");
  }

  const lockedCount = runs.filter((r) => r.state.kind === "locked").length;
  const failed = runs.flatMap((r, i) => (r.state.kind === "failed" ? [i] : []));
  const toLock = runs.flatMap((r, i) => (r.state.kind === "quoted" ? [i] : []));
  const anyLocked = lockedCount > 0;
  const busy = phase === "quoting" || phase === "locking";

  return (
    <div className="mt-10 flex flex-col gap-6">
      {editable ? (
        <section className="fyn-card rounded-card p-6 sm:p-8">
          <span className="eyebrow">Generate rows</span>
          <p className="mt-3 text-[14px] text-ink-muted">
            Monthly on day N for M months, amount X.
          </p>
          <div className="mt-5 grid grid-cols-2 gap-4 lg:grid-cols-6">
            <Input
              label="Label"
              value={gLabel}
              onChange={(e) => setGLabel(e.target.value)}
              className="col-span-2 lg:col-span-1"
            />
            <Input
              label="Day of month"
              inputMode="numeric"
              value={gDay}
              onChange={(e) => setGDay(e.target.value)}
            />
            <Input
              label="Months"
              inputMode="numeric"
              value={gMonths}
              onChange={(e) => setGMonths(e.target.value)}
            />
            <div className="flex flex-col gap-1.5">
              <label htmlFor="g-hour" className="eyebrow">
                Hour
              </label>
              <select
                id="g-hour"
                value={gHour}
                onChange={(e) => setGHour(Number(e.target.value))}
                className={fieldClass}
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {pad(h)}:00
                  </option>
                ))}
              </select>
            </div>
            <Input
              label="Amount"
              suffix="USDC"
              inputMode="decimal"
              placeholder="45,000"
              value={gAmount}
              onChange={(e) => setGAmount(e.target.value)}
              className="col-span-2 lg:col-span-1"
            />
            <div className="col-span-2 flex items-end lg:col-span-1">
              <Button variant="secondary" className="w-full" onClick={generate}>
                Add rows
              </Button>
            </div>
          </div>
          {gError ? <p className="mt-3 text-[13px] text-negative">{gError}</p> : null}
        </section>
      ) : null}

      <section className="fyn-card min-w-0 rounded-card p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <span className="eyebrow">
            Schedule · {rows.length} {rows.length === 1 ? "row" : "rows"} (at most {MAX_ROWS})
          </span>
          <div className="flex gap-2" role="radiogroup" aria-label="Direction">
            {(
              [
                ["sell_base", "Deliver USDC → EURC"],
                ["buy_base", "Deliver EURC → USDC"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={side === v}
                disabled={!editable}
                onClick={() => setSide(v)}
                className={`rounded-full border px-3 py-1.5 text-[12px] transition-colors disabled:opacity-60 ${
                  side === v
                    ? "border-white/60 bg-white/[0.08] text-ink"
                    : "border-white/[0.12] text-ink-muted"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {editable ? (
          <div className="mt-6 flex flex-col gap-4">
            {rows.map((r, i) => (
              <div
                key={r.key}
                className="grid grid-cols-2 gap-3 border-b border-line pb-4 sm:grid-cols-12 sm:items-end"
              >
                <div className="col-span-2 flex flex-col gap-1.5 sm:col-span-3">
                  <label htmlFor={`d-${r.key}`} className="eyebrow">
                    Date
                  </label>
                  <input
                    id={`d-${r.key}`}
                    type="date"
                    value={r.date}
                    onChange={(e) => setRow(i, { date: e.target.value })}
                    className={fieldClass}
                  />
                </div>
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <label htmlFor={`h-${r.key}`} className="eyebrow">
                    Hour
                  </label>
                  <select
                    id={`h-${r.key}`}
                    value={r.hour}
                    onChange={(e) => setRow(i, { hour: Number(e.target.value) })}
                    className={fieldClass}
                  >
                    {HOURS.map((h) => (
                      <option key={h} value={h}>
                        {pad(h)}:00
                      </option>
                    ))}
                  </select>
                </div>
                <Input
                  label="Amount"
                  suffix="USDC"
                  inputMode="decimal"
                  value={r.amount}
                  onChange={(e) => setRow(i, { amount: e.target.value })}
                  className="sm:col-span-3"
                />
                <Input
                  label="Label"
                  value={r.label}
                  onChange={(e) => setRow(i, { label: e.target.value })}
                  className="col-span-2 sm:col-span-3"
                />
                <div className="col-span-2 flex justify-end sm:col-span-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeRow(i)}
                    aria-label={`Remove row ${i + 1}`}
                  >
                    Remove
                  </Button>
                </div>
                {problems[i]?.length ? (
                  <p className="col-span-2 text-[13px] text-negative sm:col-span-12">
                    {problems[i]!.join(" ")}
                  </p>
                ) : null}
              </div>
            ))}
            <div className="flex flex-wrap gap-3">
              <Button variant="secondary" onClick={addRow} disabled={rows.length >= MAX_ROWS}>
                Add a row
              </Button>
              <Button onClick={quoteAll} disabled={rows.length === 0}>
                Quote all rows
              </Button>
            </div>
            <p className="text-[12px] text-ink-dim">
              Dates and hours are in your time zone. Each row must be{" "}
              {limits.minTenorSeconds / 3600} hour to {limits.maxTenorSeconds / 86_400} days ahead
              and at most{" "}
              {(BigInt(limits.maxPerLockUsdcMinor) / 1_000_000n).toLocaleString("en-US")} USDC. A
              row&apos;s label becomes its lock&apos;s reference (up to 100 characters), shown on
              the exposure map.
            </p>
          </div>
        ) : (
          <QuotedRows rows={rows} runs={runs} />
        )}

        {progress ? (
          <p className="mt-5 text-[14px] text-ink-muted" aria-live="polite">
            {progress}
          </p>
        ) : null}
      </section>

      {!editable && quoted.length > 0 ? (
        <section className="fyn-card rounded-card p-6 sm:p-8">
          <span className="eyebrow">Totals · {totals.rows} quoted rows</span>
          <dl className="mt-4 grid gap-x-8 sm:grid-cols-2">
            <Row
              label="Notional"
              value={<Money value={usdc(totals.usdcNotional)} display="code" />}
            />
            <Row
              label="You deliver"
              value={
                side === "sell_base" ? (
                  <Money value={usdc(totals.deliver.USDC)} display="code" />
                ) : (
                  <Money value={eurc(totals.deliver.EURC)} display="code" />
                )
              }
            />
            <Row
              label="You receive"
              value={
                side === "sell_base" ? (
                  <Money value={eurc(totals.receive.EURC)} display="code" />
                ) : (
                  <Money value={usdc(totals.receive.USDC)} display="code" />
                )
              }
            />
            <Row label="Fees" value={<Money value={usdc(totals.fee)} display="code" />} />
            <Row label="Deposits" value={<Money value={usdc(totals.deposit)} display="code" />} />
            <Row
              label="Paid upfront (fees + deposits)"
              value={<Money value={usdc(totals.upfront)} display="code" />}
            />
          </dl>
        </section>
      ) : null}

      {phase === "review" ? (
        <section className="fyn-card rounded-card p-6 sm:p-8">
          <p className="text-[14px] text-ink">
            {toLock.length} {toLock.length === 1 ? "row" : "rows"} ready to lock.{" "}
            {firstExpiry ? (
              left > 0 ? (
                <span className="text-ink-muted">
                  The first quote expires in{" "}
                  <span className={left <= 10 ? "text-caution" : "text-ink"}>{left} s</span>; rows
                  whose quote has expired by the time they are sent are listed as failed and can be
                  requoted.
                </span>
              ) : (
                <span className="text-caution">
                  Some quotes have expired; those rows will need a requote.
                </span>
              )
            ) : null}
          </p>
          {short ? (
            <p className="mt-3 text-[13px] text-caution">
              Your wallet holds less test USDC than these locks need upfront.{" "}
              <Link href="/account" className="underline underline-offset-4">
                Use the faucet
              </Link>{" "}
              or lock smaller amounts.
            </p>
          ) : null}
          <div className="mt-5 flex flex-wrap gap-3">
            <Button
              size="lg"
              disabled={busy || toLock.length === 0}
              onClick={() => lockAll(toLock)}
            >
              Lock {anyLocked ? "remaining" : "all"} {toLock.length}{" "}
              {toLock.length === 1 ? "row" : "rows"}
            </Button>
            {!anyLocked ? (
              <Button variant="secondary" size="lg" disabled={busy} onClick={backToEdit}>
                Edit schedule
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {phase === "done" ? (
        <section className="fyn-card rounded-card p-6 sm:p-8">
          <p className="text-[15px] text-ink">
            {lockedCount} of {rows.length} rows locked.
          </p>
          {failed.length > 0 ? (
            <>
              <p className="mt-2 text-[14px] text-ink-muted">
                Failed: {failed.map((i) => `row ${i + 1}`).join(", ")}. Retrying resends rows whose
                outcome is unknown with the same key (so nothing locks twice) and requotes the rest.
              </p>
              <div className="mt-5 flex flex-wrap gap-3">
                <Button disabled={busy} onClick={retryFailed}>
                  Retry failed rows
                </Button>
                <Link href="/locks" className="fyn-pill-dark">
                  Exposure map
                </Link>
              </div>
            </>
          ) : (
            <div className="mt-5 flex flex-wrap gap-3">
              <Link href="/locks" className="fyn-pill-light">
                <span>See the exposure map</span>
                <span className="fyn-chevron" aria-hidden="true">
                  ›
                </span>
              </Link>
              <Button variant="secondary" onClick={reset}>
                New schedule
              </Button>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}

function RowStatus({ run }: { run: Run }) {
  switch (run.state.kind) {
    case "locked":
      return (
        <Link
          href={`/locks/${run.state.lockId}`}
          className="text-positive underline underline-offset-4"
        >
          Locked
        </Link>
      );
    case "failed":
      return (
        <span className="text-negative">{run.state.unknown ? "Unknown, retry" : "Failed"}</span>
      );
    case "quoted":
      return <span className="text-ink-muted">Quoted</span>;
    default:
      return <span className="text-ink-dim">Waiting</span>;
  }
}

/** Each row with its rate beside the fee, deposit, maturity and counterparty. */
function QuotedRows({ rows, runs }: { rows: ScheduleRow[]; runs: Run[] }) {
  const cell = "px-3 py-3 align-top";
  return (
    <>
      <div className="mt-6 hidden overflow-x-auto rounded-control border border-line lg:block">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-line">
              {[
                "#",
                "Label",
                "Maturity",
                "Rate",
                "You receive",
                "Fee",
                "Deposit",
                "Counterparty",
                "Status",
              ].map((h) => (
                <th key={h} scope="col" className="eyebrow px-3 py-3 text-left font-normal">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const run = runs[i];
              const q = run?.quote;
              return (
                <tr key={r.key} className="border-b border-line last:border-0">
                  <td className={`${cell} text-ink-dim`}>{i + 1}</td>
                  <td className={`${cell} text-ink`}>{rowReference(r.label) ?? "—"}</td>
                  <td className={cell}>
                    {q ? (
                      <LocalTime iso={q.maturity} withZone={false} />
                    ) : (
                      `${r.date} ${pad(r.hour)}:00`
                    )}
                  </td>
                  <td className={`${cell} tabular`}>{q ? rateText(q.rate) : "—"}</td>
                  <td className={`${cell} tabular`}>
                    {q ? (
                      <Money value={receiveMoney(q.side, q.receiveAmount)} display="code" />
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className={`${cell} tabular`}>
                    {q ? (
                      <Money value={usdc(BigInt(q.fee) + BigInt(q.partnerMarkup))} display="code" />
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className={`${cell} tabular`}>
                    {q ? <Money value={usdc(q.deposit)} display="code" /> : "—"}
                  </td>
                  <td className={`${cell} text-ink-muted`}>{q ? q.counterparty : "—"}</td>
                  <td className={cell}>{run ? <RowStatus run={run} /> : null}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="mt-6 flex flex-col gap-3 lg:hidden">
        {rows.map((r, i) => {
          const run = runs[i];
          const q = run?.quote;
          return (
            <li key={r.key} className="rounded-control border border-line p-4">
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 text-[14px] text-ink">
                  {i + 1}. {rowReference(r.label) ?? "Row"}
                </p>
                {run ? <RowStatus run={run} /> : null}
              </div>
              {q ? (
                <dl className="mt-3 text-[13px]">
                  <Row label="Maturity" value={<LocalTime iso={q.maturity} withZone={false} />} />
                  <Row label="Rate" value={rateText(q.rate)} />
                  <Row
                    label="You receive"
                    value={<Money value={receiveMoney(q.side, q.receiveAmount)} display="code" />}
                  />
                  <Row
                    label="Fee"
                    value={
                      <Money value={usdc(BigInt(q.fee) + BigInt(q.partnerMarkup))} display="code" />
                    }
                  />
                  <Row label="Deposit" value={<Money value={usdc(q.deposit)} display="code" />} />
                  <Row label="Counterparty" value={q.counterparty} />
                </dl>
              ) : (
                <p className="mt-2 text-[13px] text-ink-dim">
                  {r.date} {pad(r.hour)}:00
                </p>
              )}
              {run?.error ? <ErrorNote className="mt-3" error={run.error} /> : null}
            </li>
          );
        })}
      </ul>

      {runs.some((r) => r.error) ? (
        <div className="mt-6 hidden flex-col gap-3 lg:flex">
          {runs.map((r, i) =>
            r.error ? (
              <div key={rows[i]?.key ?? i}>
                <p className="eyebrow mb-1.5">Row {i + 1}</p>
                <ErrorNote error={r.error} />
              </div>
            ) : null,
          )}
        </div>
      ) : null}
    </>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-2.5 last:border-0">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right text-ink">{value}</dd>
    </div>
  );
}

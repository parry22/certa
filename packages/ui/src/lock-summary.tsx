import type { ReactNode } from "react";
import { cn } from "./cn.js";

export interface LockSummaryRow {
  label: string;
  value: ReactNode;
}

/**
 * A lock or quote at a glance, as the site's cards show it: an eyebrow, the guaranteed amount
 * large, then the terms. The brief's rule is built in: a rate never appears without the fee,
 * the deposit, the settlement date and the counterparty beside it, so those four are required.
 */
export function LockSummary({
  eyebrow,
  status,
  headline,
  amount,
  rate,
  fee,
  deposit,
  settles,
  counterparty,
  extra = [],
  note,
  className,
}: {
  eyebrow: string;
  status?: ReactNode;
  /** Words before the amount, e.g. "You receive". */
  headline: string;
  amount: ReactNode;
  rate: ReactNode;
  fee: ReactNode;
  deposit: ReactNode;
  settles: ReactNode;
  counterparty: ReactNode;
  extra?: LockSummaryRow[];
  /** Small print under the terms, e.g. "Example figures, not a quote." */
  note?: ReactNode;
  className?: string;
}) {
  const rows: LockSummaryRow[] = [
    { label: "Rate", value: rate },
    { label: "Fee", value: fee },
    { label: "Deposit", value: deposit },
    { label: "Settles", value: settles },
    { label: "Counterparty", value: counterparty },
    ...extra,
  ];
  return (
    <section className={cn("fyn-card rounded-card p-6 sm:p-7", className)}>
      <div className="flex items-center justify-between gap-4">
        <span className="eyebrow">{eyebrow}</span>
        {status}
      </div>
      <p className="mt-5 text-[15px] text-ink-muted">{headline}</p>
      <p className="mt-1 text-3xl font-normal tracking-[-0.03em] text-ink sm:text-4xl">{amount}</p>
      <dl className="mt-6 border-t border-line">
        {rows.map((r) => (
          <div
            key={r.label}
            className="flex items-baseline justify-between gap-4 border-b border-line py-3 last:border-0"
          >
            <dt className="text-[13px] text-ink-muted">{r.label}</dt>
            <dd className="tabular text-right text-[14px] text-ink">{r.value}</dd>
          </div>
        ))}
      </dl>
      {note ? <p className="mt-4 text-[12px] leading-relaxed text-ink-dim">{note}</p> : null}
    </section>
  );
}

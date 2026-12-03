import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Money } from "@certa/ui";
import type { Lock } from "@certa-fx/sdk";
import { PageHead } from "../../../components/app-shell";
import { ErrorNote } from "../../../components/error-note";
import { LocalTime } from "../../../components/local-time";
import { LockStatus } from "../../../components/status";
import { requireCerta } from "../../../lib/certa";
import { findCompany } from "../../../lib/company";
import { toUserError } from "../../../lib/errors";
import { deliverMoney, eurc, receiveMoney, sideText, usdc } from "../../../lib/format";
import { monthLabel } from "../../../lib/schedule";

export const metadata: Metadata = { title: "Exposure" };

/** Locks still open: their amounts are what the exposure map adds up. */
const OPEN = new Set(["pending", "active"]);
const MAX_LOCKS = 1000;

/** The EURC leg of a lock: received for sell_base, delivered for buy_base. */
const eurcLeg = (l: Lock) => BigInt(l.side === "sell_base" ? l.receiveAmount : l.deliverAmount);

interface Month {
  key: string;
  label: string;
  locks: Lock[];
  usdc: bigint;
  eurc: bigint;
}

export default async function ExposurePage() {
  const certa = await requireCerta("/locks");
  let locks: Lock[] = [];
  let company = null;
  let error = null;
  try {
    company = await findCompany(certa);
    if (company) {
      const id = company.id;
      for await (const l of certa.paginate((p) =>
        certa.locks.list({ ...p, customerId: id, limit: 100 }),
      )) {
        locks.push(l);
        if (locks.length >= MAX_LOCKS) break;
      }
    }
  } catch (e) {
    error = toUserError(e);
  }
  locks = locks.sort((a, b) => Date.parse(a.maturity) - Date.parse(b.maturity));

  const now = Date.now();
  const open = locks.filter((l) => OPEN.has(l.status));
  const openUsdc = open.reduce((t, l) => t + BigInt(l.usdcNotional), 0n);
  const openEurc = open.reduce((t, l) => t + eurcLeg(l), 0n);
  const deposits = open.reduce((t, l) => t + BigInt(l.deposit), 0n);
  const next = open.find((l) => Date.parse(l.maturity) > now);

  const months: Month[] = [];
  for (const l of locks) {
    const d = new Date(l.maturity);
    const key = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    let m = months.find((x) => x.key === key);
    if (!m) {
      m = {
        key,
        label: monthLabel(d.getUTCFullYear(), d.getUTCMonth() + 1),
        locks: [],
        usdc: 0n,
        eurc: 0n,
      };
      months.push(m);
    }
    m.locks.push(l);
    if (OPEN.has(l.status)) {
      m.usdc += BigInt(l.usdcNotional);
      m.eurc += eurcLeg(l);
    }
  }

  return (
    <>
      <PageHead
        eyebrow="Exposure map"
        title={company ? company.name : "Your locks"}
        lead="Every lock by the month it matures (UTC). Totals count open locks only: pending or active."
        aside={
          <div className="flex flex-wrap gap-3">
            <Link href="/new" className="fyn-pill-light">
              <span>New lock</span>
              <span className="fyn-chevron" aria-hidden="true">
                ›
              </span>
            </Link>
            <Link href="/schedule" className="fyn-pill-dark">
              Lock a schedule
            </Link>
          </div>
        }
      />

      {error ? <ErrorNote className="mt-8" error={error} /> : null}
      {!error && !company ? (
        <div className="fyn-card mt-10 rounded-card p-6 text-[14px] text-ink-muted">
          Set up your company to start locking.{" "}
          <Link href="/account" className="text-ink underline underline-offset-4">
            Open Account
          </Link>
        </div>
      ) : null}

      {company ? (
        <section className="mt-10 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Open notional" value={<Money value={usdc(openUsdc)} display="code" />} />
          <Stat label="EURC locked" value={<Money value={eurc(openEurc)} display="code" />} />
          <Stat label="Deposits held" value={<Money value={usdc(deposits)} display="code" />} />
          <Stat
            label="Next maturity"
            value={
              next ? (
                <Link href={`/locks/${next.id}`} className="hover:underline">
                  <LocalTime iso={next.maturity} withZone={false} />
                </Link>
              ) : (
                "None"
              )
            }
          />
        </section>
      ) : null}

      {company && locks.length === 0 && !error ? (
        <div className="fyn-card mt-8 rounded-card p-8 text-center text-[14px] text-ink-muted">
          No locks yet. Lock one payment, or a whole payroll calendar at once.
        </div>
      ) : null}

      <div className="mt-10 flex flex-col gap-10">
        {months.map((m) => (
          <section key={m.key} aria-labelledby={`m-${m.key}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b border-line pb-3">
              <h2 id={`m-${m.key}`} className="text-xl font-normal text-ink">
                {m.label}
              </h2>
              <p className="text-[13px] text-ink-muted">
                Locked <Money value={usdc(m.usdc)} display="code" className="text-ink" /> ·{" "}
                <Money value={eurc(m.eurc)} display="code" className="text-ink" />
              </p>
            </div>
            <ul className="divide-y divide-line">
              {m.locks.map((l) => (
                <li key={l.id}>
                  <Link
                    href={`/locks/${l.id}`}
                    className={`flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-4 transition-colors hover:bg-white/[0.02] ${
                      OPEN.has(l.status) ? "" : "opacity-60"
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-[14px] break-words text-ink">
                        <LocalTime iso={l.maturity} />
                        {l.reference ? (
                          <span className="text-ink-muted"> · {l.reference}</span>
                        ) : null}
                      </p>
                      <p className="mt-0.5 text-[12px] text-ink-dim">{sideText(l.side)}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[14px]">
                      <span className="text-ink-muted">
                        <Money value={deliverMoney(l.side, l.deliverAmount)} display="code" />
                        <span aria-hidden="true"> → </span>
                        <span className="sr-only"> for </span>
                        <Money
                          value={receiveMoney(l.side, l.receiveAmount)}
                          display="code"
                          className="text-ink"
                        />
                      </span>
                      <span className="text-[12px] text-ink-dim">
                        Deposit <Money value={usdc(l.deposit)} display="code" />
                      </span>
                      <LockStatus status={l.status} maturity={l.maturity} now={now} />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {locks.length >= MAX_LOCKS ? (
        <p className="mt-6 text-[13px] text-ink-dim">Showing the first {MAX_LOCKS} locks.</p>
      ) : null}
    </>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="fyn-card min-w-0 rounded-card p-4 sm:p-5">
      <p className="eyebrow">{label}</p>
      <p className="mt-2 truncate text-[15px] text-ink sm:text-lg">{value}</p>
    </div>
  );
}

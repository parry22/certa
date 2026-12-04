import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Money } from "@certa/ui";
import type { Lock } from "@certa-fx/sdk";
import { PageHead } from "../../../components/app-shell";
import { ErrorNote } from "../../../components/error-note";
import { LocalTime } from "../../../components/local-time";
import { LockStatus } from "../../../components/status";
import { walletBalances } from "../../../lib/chain";
import { requireCerta } from "../../../lib/certa";
import { findCompany } from "../../../lib/company";
import { toUserError } from "../../../lib/errors";
import { exposure, nonZero, OPEN_STATUSES, type TokenAmounts } from "../../../lib/exposure";
import { deliverMoney, eurc, receiveMoney, sideText, usdc } from "../../../lib/format";

export const metadata: Metadata = { title: "Exposure" };

const MAX_LOCKS = 1000;

export default async function ExposurePage() {
  const certa = await requireCerta("/locks");
  const locks: Lock[] = [];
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
  const now = Date.now();
  const map = exposure(locks, now);
  const { months, next } = map;
  // What you hold: the company wallet the locks deliver from and pay out to.
  const held = company ? await walletBalances(company.managedWallet) : null;

  return (
    <>
      <PageHead
        eyebrow="Exposure map"
        title={company ? company.name : "Your locks"}
        lead="What you hold, what you owe and when: every lock by the month it matures (UTC). What you deliver and what you receive are summed apart, per token, over open locks only: pending or active."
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
        <section className="mt-10 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat
            label="Wallet holds"
            value={
              held ? (
                <Amounts t={{ USDC: BigInt(held.usdc), EURC: BigInt(held.eurc) }} />
              ) : (
                "Unavailable"
              )
            }
          />
          <Stat label="You deliver" value={<Amounts t={map.deliver} />} />
          <Stat label="You receive" value={<Amounts t={map.receive} />} />
          <Stat label="Deposits held" value={<Money value={usdc(map.deposits)} display="code" />} />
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
                Deliver <Amounts t={m.deliver} className="text-ink" />
                <span aria-hidden="true"> → </span>
                <span className="sr-only"> and </span>
                receive <Amounts t={m.receive} className="text-ink" />
              </p>
            </div>
            <ul className="divide-y divide-line">
              {m.locks.map((l) => (
                <li key={l.id}>
                  <Link
                    href={`/locks/${l.id}`}
                    className={`flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-4 transition-colors hover:bg-white/[0.02] ${
                      OPEN_STATUSES.has(l.status) ? "" : "opacity-60"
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
        <p className="mt-6 text-[13px] text-ink-dim">
          Showing the first {MAX_LOCKS} locks; the totals cover these only.
        </p>
      ) : null}
    </>
  );
}

/** Token amounts, USDC first, zero tokens left out. */
function Amounts({ t, className }: { t: TokenAmounts; className?: string }) {
  return (
    <>
      {nonZero(t).map((a, i) => (
        <span key={a.token}>
          {i > 0 ? " · " : ""}
          <Money
            value={a.token === "USDC" ? usdc(a.minor) : eurc(a.minor)}
            display="code"
            {...(className ? { className } : {})}
          />
        </span>
      ))}
    </>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="fyn-card min-w-0 rounded-card p-4 sm:p-5">
      <p className="eyebrow">{label}</p>
      <p className="mt-2 text-[15px] break-words text-ink sm:text-lg">{value}</p>
    </div>
  );
}

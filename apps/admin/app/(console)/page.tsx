import type { ReactNode } from "react";
import Link from "next/link";
import type { CertaConfig } from "@certa/config";
import { redirect } from "next/navigation";
import { fromMinorString } from "@certa/money";
import { Money } from "@certa/ui";
import { Notice } from "../../components/notice";
import { countSiteInterest, listUnreviewedRuns } from "../../lib/admin-api";
import { docHref, REFERENCES, RUNBOOKS, type DocLink } from "../../lib/docs";
import { bpsPercent, formatCount } from "../../lib/format";
import { riskLimits } from "../../lib/risk-limits";
import { EXPIRED_PATH, requireSession } from "../../lib/session";
import { INTEREST_KINDS } from "../../lib/types";

const KIND_LABEL: Record<string, string> = {
  runway: "Runway",
  pool: "Pool",
  demo: "Demo",
  partners: "Partners",
};

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-1 text-[28px] leading-none font-normal tracking-tight text-ink">{value}</dd>
      {sub ? <dd className="mt-1.5 text-[13px] text-ink-muted">{sub}</dd> : null}
    </div>
  );
}

function Doc({ doc }: { doc: DocLink }) {
  const link = docHref(doc.path);
  return (
    <li className="flex flex-col gap-1 border-b border-line py-3 last:border-0">
      {link ? (
        <a href={link} className="fyn-link-underline self-start" target="_blank" rel="noreferrer">
          {doc.title}{" "}
          <span className="fyn-arrow" aria-hidden="true">
            ↗
          </span>
        </a>
      ) : (
        <span className="text-[14px] font-medium text-ink">{doc.title}</span>
      )}
      <code className="font-mono-ui text-[12px] break-all text-ink-dim">{doc.path}</code>
      <span className="text-[13px] text-ink-muted">{doc.note}</span>
    </li>
  );
}

function limitRows(risk: CertaConfig["risk"]): Array<[string, ReactNode]> {
  const usd = (minor: string) => <Money value={fromMinorString(minor, "USDC")} />;
  return [
    ["Per lock, max", usd(risk.maxPerLockUsdcMinor)],
    ["Per customer, max", usd(risk.maxPerCustomerUsdcMinor)],
    ["Net per pair, max", usd(risk.maxNetPerPairUsdcMinor)],
    ["Pool utilisation, max", bpsPercent(risk.maxPoolUtilisationBps)],
    ["Pool reserve per lock", `${bpsPercent(risk.poolReserveBps)} of notional`],
    ["Pool withdrawal notice", `${risk.poolWithdrawNoticeDays} days`],
  ];
}

export default async function Overview() {
  const { token } = await requireSession();
  const [runs, interest] = await Promise.all([listUnreviewedRuns(token), countSiteInterest(token)]);
  if (
    (!runs.ok && runs.error.reason === "unauthorized") ||
    (!interest.ok && interest.error.reason === "unauthorized")
  ) {
    redirect(EXPIRED_PATH);
  }
  const limits = riskLimits();
  const mismatches = runs.ok ? runs.data.reduce((n, r) => n + r.mismatches.length, 0) : 0;

  return (
    <div className="flex flex-col gap-10">
      <section className="fyn-enter-1 max-w-2xl">
        <span className="eyebrow">Operations</span>
        <h1 className="fyn-h2 mt-4 text-ink">Overview</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-muted">
          What needs a person today, and the limits this environment runs with.
        </p>
      </section>

      <section className="fyn-enter-2 grid min-w-0 gap-4 md:grid-cols-2">
        <div className="fyn-card flex min-w-0 flex-col rounded-card p-5 sm:p-6">
          <h2 className="text-[15px] font-medium text-ink">Reconciliation</h2>
          {runs.ok ? (
            <>
              <dl className="mt-5 grid grid-cols-2 gap-4">
                <Stat label="Unreviewed runs" value={formatCount(runs.data.length)} />
                <Stat label="Mismatches" value={formatCount(mismatches)} />
              </dl>
              <p className="mt-5 text-[13px] leading-relaxed text-ink-muted">
                {runs.data.length === 0
                  ? "Nothing waiting for review."
                  : "A run with mismatches paused new locks. Reviewing closes the risk event; it never unpauses."}
              </p>
            </>
          ) : (
            <Notice tone="negative" className="mt-4">
              {runs.error.message}
            </Notice>
          )}
          <Link href="/reconciliation" className="fyn-link-underline mt-auto self-start pt-5">
            Review runs{" "}
            <span className="fyn-arrow" aria-hidden="true">
              →
            </span>
          </Link>
        </div>

        <div className="fyn-card flex min-w-0 flex-col rounded-card p-5 sm:p-6">
          <h2 className="text-[15px] font-medium text-ink">Waitlists and demo requests</h2>
          {interest.ok ? (
            <dl className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Stat
                label="All"
                value={`${formatCount(interest.data.total)}${interest.data.capped ? "+" : ""}`}
              />
              {INTEREST_KINDS.map((k) => (
                <Stat
                  key={k}
                  label={KIND_LABEL[k] ?? k}
                  value={`${formatCount(interest.data.byKind[k] ?? 0)}${interest.data.capped ? "+" : ""}`}
                />
              ))}
            </dl>
          ) : (
            <Notice tone="negative" className="mt-4">
              {interest.error.message}
            </Notice>
          )}
          <Link href="/interest" className="fyn-link-underline mt-auto self-start pt-5">
            See sign-ups{" "}
            <span className="fyn-arrow" aria-hidden="true">
              →
            </span>
          </Link>
        </div>
      </section>

      <section className="fyn-enter-3 grid min-w-0 gap-4 md:grid-cols-[3fr_2fr]">
        <div className="fyn-card min-w-0 rounded-card p-5 sm:p-6">
          <h2 className="text-[15px] font-medium text-ink">Risk limits</h2>
          {limits.ok ? (
            <>
              <p className="mt-1 text-[13px] text-ink-muted">
                From @certa/config for <span className="text-ink">{limits.env}</span> on{" "}
                {limits.chain}. The contracts enforce their own copy: check RiskManager on-chain
                after any change.
              </p>
              <dl className="mt-5 divide-y divide-line text-[14px]">
                {limitRows(limits.risk).map(([label, value]) => (
                  <div key={label} className="flex items-baseline justify-between gap-4 py-2.5">
                    <dt className="text-ink-muted">{label}</dt>
                    <dd className="tabular text-right text-ink">{value}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <Notice tone="negative" className="mt-4">
              {limits.message}
            </Notice>
          )}
        </div>

        <div className="fyn-card min-w-0 rounded-card p-5 sm:p-6">
          <h2 className="text-[15px] font-medium text-ink">Runbooks</h2>
          {RUNBOOKS.length > 0 ? (
            <ul className="mt-2">
              {RUNBOOKS.map((d) => (
                <Doc key={d.path} doc={d} />
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[13px] leading-relaxed text-ink-muted">
              No runbooks are written yet: docs/ has none. Until then, start from the reference
              below.
            </p>
          )}
          <h3 className="eyebrow mt-6">Reference</h3>
          <ul className="mt-1">
            {REFERENCES.map((d) => (
              <Doc key={d.path} doc={d} />
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}

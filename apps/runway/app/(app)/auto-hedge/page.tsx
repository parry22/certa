import type { Metadata } from "next";
import Link from "next/link";
import { randomUUID } from "node:crypto";
import { Badge } from "@certa/ui";
import type { HedgeRule, HedgeRuleRun } from "@certa-fx/sdk";
import { PageHead } from "../../../components/app-shell";
import { AutoRefresh } from "../../../components/auto-refresh";
import { ErrorNote } from "../../../components/error-note";
import { LocalTime } from "../../../components/local-time";
import { requireCerta } from "../../../lib/certa";
import { findCompany } from "../../../lib/company";
import { appLimits } from "../../../lib/config";
import { toUserError } from "../../../lib/errors";
import { utcDateTime } from "../../../lib/format";
import {
  anyRunning,
  leadText,
  moneyText,
  okStreak,
  outcomeView,
  ruleSentence,
} from "../../../lib/hedge-rule";
import { RuleControls } from "./rule-controls";
import { RuleForm } from "./rule-form";

export const metadata: Metadata = { title: "Auto-hedge" };

/** Runs shown per rule, newest first. */
const RUNS_SHOWN = 12;

type RuleWithRuns = { rule: HedgeRule; runs: HedgeRuleRun[] };

export default async function AutoHedgePage() {
  const certa = await requireCerta("/auto-hedge");
  let company = null;
  let error = null;
  const rules: RuleWithRuns[] = [];
  try {
    company = await findCompany(certa);
    if (company) {
      const page = await certa.hedgeRules.list({ customerId: company.id, limit: 25 });
      for (const rule of page.data) {
        if (rule.status === "archived") continue;
        const runs = await certa.hedgeRules.runs(rule.id, { limit: RUNS_SHOWN });
        rules.push({ rule, runs: runs.data });
      }
    }
  } catch (e) {
    error = toUserError(e);
  }
  const ready = company?.kybStatus === "approved" && Boolean(company.managedWallet);
  const running = rules.some((r) => anyRunning(r.runs));

  return (
    <>
      <PageHead
        eyebrow="Auto-hedge"
        title="Hedge your payroll every month"
        lead="Set a rule once: each month, a set share of your euro payroll is locked ahead of payday, from your sandbox wallet, maturing on payday. Every run is listed below with what it locked or why it did not."
      />
      <AutoRefresh seconds={4} active={running} />
      {error ? <ErrorNote className="mt-8" error={error} /> : null}
      {!error && !ready ? (
        <div className="mt-8 rounded-control border border-caution/30 bg-caution/10 px-4 py-3 text-[14px] text-ink">
          {company
            ? "Your company's business checks are not approved yet, so rules cannot lock."
            : "Set up your company first: rules lock for it."}{" "}
          <Link href="/account" className="underline underline-offset-4">
            Open Account
          </Link>
        </div>
      ) : null}

      {rules.length > 0 ? (
        <div className="mt-10 flex flex-col gap-6">
          {rules.map(({ rule, runs }) => (
            <RuleCard key={rule.id} rule={rule} runs={runs} />
          ))}
        </div>
      ) : null}

      {company && ready ? (
        <section aria-labelledby="new-rule" className="fyn-card mt-10 rounded-card p-6 sm:p-8">
          <h2 id="new-rule" className="text-xl font-normal text-ink">
            {rules.length ? "Add a rule" : "Create your first rule"}
          </h2>
          <p className="mt-2 text-[14px] text-ink-muted">
            Hedge a share of your monthly euro payroll. You can pause or stop it at any time.
          </p>
          <RuleForm limits={appLimits()} formKey={`runway-rule-${randomUUID()}`} />
        </section>
      ) : null}
    </>
  );
}

function RuleCard({ rule, runs }: RuleWithRuns) {
  const streak = okStreak(runs);
  const headingId = `rule-${rule.id}`;
  const live = rule.status === "active" ? "active" : "paused";
  return (
    <section aria-labelledby={headingId} className="fyn-card rounded-card p-6 sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id={headingId} className="text-xl font-normal break-words text-ink">
            {rule.name}
          </h2>
          <p className="mt-1 text-[14px] text-ink-muted">
            {ruleSentence(rule)}; locked {leadText(rule.tenorSeconds)} ahead.
          </p>
        </div>
        {live === "active" ? (
          <Badge tone="positive">Active</Badge>
        ) : (
          <Badge tone="caution">Paused</Badge>
        )}
      </div>

      <dl className="mt-5 grid grid-cols-1 gap-4 text-[14px] sm:grid-cols-3">
        <div>
          <dt className="eyebrow">Next payday</dt>
          <dd className="mt-1 text-ink">
            {rule.nextPaymentAt ? <LocalTime iso={rule.nextPaymentAt} /> : "None while paused"}
          </dd>
        </div>
        <div>
          <dt className="eyebrow">Next lock</dt>
          <dd className="mt-1 text-ink">
            {rule.nextRunAt ? <LocalTime iso={rule.nextRunAt} /> : "None while paused"}
          </dd>
        </div>
        <div>
          <dt className="eyebrow">Locked in a row</dt>
          <dd className="mt-1 text-ink">{streak}</dd>
        </div>
      </dl>

      <RuleControls ruleId={rule.id} name={rule.name} status={live} />

      <h3 className="mt-8 text-[15px] font-medium text-ink">Run history</h3>
      {runs.length === 0 ? (
        <p className="mt-2 text-[14px] text-ink-muted">
          No runs yet. The first runs {leadText(rule.tenorSeconds)} before the next payday.
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[14px]">
            <caption className="sr-only">
              Runs of {rule.name}, newest first: one row per payday the rule reached.
            </caption>
            <thead>
              <tr className="border-b border-line text-[12px] text-ink-dim">
                <th scope="col" className="py-2 pr-4 font-normal">
                  Payday
                </th>
                <th scope="col" className="py-2 pr-4 font-normal">
                  Outcome
                </th>
                <th scope="col" className="py-2 pr-4 font-normal">
                  Hedged
                </th>
                <th scope="col" className="py-2 pr-4 font-normal">
                  Lock
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {runs.map((run) => {
                const o = outcomeView(run);
                return (
                  <tr key={run.id} className="align-top">
                    <td className="py-3 pr-4 text-ink">
                      <LocalTime iso={run.paymentAt} />
                      {run.trigger === "sandbox" ? (
                        <span className="block text-[12px] text-ink-dim">Run by hand</span>
                      ) : null}
                    </td>
                    <td className="py-3 pr-4">
                      <Badge tone={o.tone}>{o.label}</Badge>
                      {run.reason && run.outcome !== "ok" ? (
                        <span className="mt-1 block max-w-xs text-[12px] break-words text-ink-muted">
                          {run.reason}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-3 pr-4 text-ink-muted">
                      {moneyText(run.targetAmount, run.amountCurrency)}
                      {run.usdcNotional ? (
                        <span className="block text-[12px] text-ink-dim">
                          for {moneyText(run.usdcNotional, "USDC", "code")}
                          {run.capped ? " (capped)" : ""}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-3 pr-4">
                      {run.lockId ? (
                        <Link
                          href={`/locks/${run.lockId}`}
                          aria-label={`View lock for payday ${utcDateTime(run.paymentAt)}`}
                          className="text-ink underline underline-offset-4"
                        >
                          View lock
                        </Link>
                      ) : (
                        <span className="text-ink-dim">None</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { PageHead } from "../../../components/app-shell";
import { ErrorNote } from "../../../components/error-note";
import { walletBalances } from "../../../lib/chain";
import { requireCerta } from "../../../lib/certa";
import { findCompany } from "../../../lib/company";
import { appLimits } from "../../../lib/config";
import { toUserError } from "../../../lib/errors";
import { ScheduleBuilder } from "./schedule-builder";

export const metadata: Metadata = { title: "Schedule" };

export default async function SchedulePage() {
  const certa = await requireCerta("/schedule");
  let company = null;
  let error = null;
  try {
    company = await findCompany(certa);
  } catch (e) {
    error = toUserError(e);
  }
  const balances = company ? await walletBalances(company.managedWallet) : null;
  const ready = company?.kybStatus === "approved" && Boolean(company.managedWallet);
  return (
    <>
      <PageHead
        eyebrow="Schedule batching"
        title="Lock a whole payment calendar"
        lead="Lock an entire quarterly payroll or loan repayment calendar where every date is protected in its own contract. Quote every row, check the totals, then lock them all."
      />
      {error ? <ErrorNote className="mt-8" error={error} /> : null}
      {!error && !ready ? (
        <div className="mt-8 rounded-control border border-caution/30 bg-caution/10 px-4 py-3 text-[14px] text-ink">
          {company
            ? "Your company's business checks are not approved yet, so quotes will be refused."
            : "Set up your company first: quotes are made for it."}{" "}
          <Link href="/account" className="underline underline-offset-4">
            Open Account
          </Link>
        </div>
      ) : null}
      <ScheduleBuilder limits={appLimits()} balanceUsdc={balances?.usdc ?? null} />
    </>
  );
}

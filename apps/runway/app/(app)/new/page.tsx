import type { Metadata } from "next";
import Link from "next/link";
import { productName } from "@certa/config";
import { PageHead } from "../../../components/app-shell";
import { ErrorNote } from "../../../components/error-note";
import { walletBalances } from "../../../lib/chain";
import { requireCerta } from "../../../lib/certa";
import { findCompany } from "../../../lib/company";
import { appLimits } from "../../../lib/config";
import { toUserError } from "../../../lib/errors";
import { tenorPresets } from "../../../lib/tenor";
import type { Side } from "../../../lib/types";
import { NewLockForm } from "./new-lock-form";

export const metadata: Metadata = { title: "New lock" };

export default async function NewLockPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const certa = await requireCerta("/new");
  const limits = appLimits();

  // Deep links from the website: ?amount=<whole USDC>&tenorSeconds=<n>&side=sell_base
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const amount = one("amount");
  const tenor = Number(one("tenorSeconds"));
  const side = one("side");
  const initial = {
    amount: amount && /^\d{1,12}$/.test(amount) ? amount : "",
    side: (side === "buy_base" ? "buy_base" : "sell_base") as Side,
    tenorSeconds:
      Number.isInteger(tenor) && tenor >= limits.minTenorSeconds && tenor <= limits.maxTenorSeconds
        ? tenor
        : null,
  };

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
        eyebrow="New lock"
        title="Lock a rate"
        lead="Fix what you receive at an exact date and hour, from one hour to one year. Quotes are firm for 30 seconds."
      />
      {error ? <ErrorNote className="mt-8" error={error} /> : null}
      {!error && !ready ? (
        <div className="mt-8 rounded-control border border-caution/30 bg-caution/10 px-4 py-3 text-[14px] text-ink">
          {company
            ? company.managedWallet
              ? "Your company's business checks are not approved yet, so quotes will be refused."
              : "Your company has no managed wallet for the app to sign with."
            : "Set up your company first: quotes are made for it."}{" "}
          <Link href="/account" className="underline underline-offset-4">
            Open Account
          </Link>
        </div>
      ) : null}
      <NewLockForm
        limits={limits}
        presets={tenorPresets(new Date())}
        initial={initial}
        balanceUsdc={balances?.usdc ?? null}
        name={productName()}
      />
    </>
  );
}

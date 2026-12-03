import type { Metadata } from "next";
import type { ReactNode } from "react";
import { productName } from "@certa/config";
import { Money } from "@certa/ui";
import { AutoRefresh } from "../../../components/auto-refresh";
import { PageHead } from "../../../components/app-shell";
import { ErrorNote } from "../../../components/error-note";
import { KybBadge } from "../../../components/status";
import { walletBalances } from "../../../lib/chain";
import { requireCerta, signedInAs } from "../../../lib/certa";
import { COUNTRIES, findCompany } from "../../../lib/company";
import { appConfig } from "../../../lib/config";
import { toUserError } from "../../../lib/errors";
import { eurc, usdc } from "../../../lib/format";
import { CompanySetup, FaucetButton, StartChecks } from "./account-forms";

export const metadata: Metadata = { title: "Account" };

export default async function AccountPage() {
  const certa = await requireCerta("/account");
  const who = await signedInAs();
  let company: Awaited<ReturnType<typeof findCompany>> = null;
  let error = null;
  try {
    company = await findCompany(certa);
  } catch (e) {
    error = toUserError(e);
  }
  const config = appConfig();
  const balances = company ? await walletBalances(company.managedWallet) : null;
  const explorer = config.chain.explorerUrl;

  return (
    <>
      <PageHead
        eyebrow="Account"
        title="Your company and wallet"
        lead="Quotes and locks are made for your company. Its business checks must pass first; in the sandbox they pass on their own within a minute, then its wallet is approved on-chain."
      />
      {error ? <ErrorNote className="mt-8" error={error} /> : null}

      {!error && !company ? (
        <section className="fyn-card mt-10 max-w-2xl rounded-card p-6 sm:p-8">
          <span className="eyebrow">Set up your company</span>
          <p className="mt-3 text-[14px] text-ink-muted">
            We create your company as a customer in your organisation, with a sandbox wallet that
            the app signs with, and start its business checks.
          </p>
          <CompanySetup countries={COUNTRIES} />
        </section>
      ) : null}

      {company ? (
        <div className="mt-10 grid gap-6 lg:grid-cols-2">
          <section className="fyn-card min-w-0 rounded-card p-6 sm:p-8">
            <div className="flex items-center justify-between gap-4">
              <span className="eyebrow">Company</span>
              <KybBadge status={company.kybStatus} />
            </div>
            <p className="mt-4 text-2xl font-normal tracking-[-0.02em] text-ink">{company.name}</p>
            <dl className="mt-5 border-t border-line text-[14px]">
              <Row label="Country" value={company.country} />
              <Row label="Business checks" value={kybText(company.kybStatus)} />
              <Row
                label="Customer id"
                value={<span className="font-mono-ui text-[12px] break-all">{company.id}</span>}
              />
            </dl>
            {company.kybStatus === "pending" ? (
              <p className="mt-4 text-[13px] text-ink-muted">
                Checking… this page refreshes on its own. The sandbox approves in seconds, then the
                wallet is approved on-chain by the keeper.
              </p>
            ) : null}
            {company.kybStatus === "not_started" ? <StartChecks /> : null}
            {company.kybStatus === "rejected" ? (
              <p className="mt-4 text-[13px] text-negative">
                The checks were rejected. In the sandbox this happens when the company name contains
                REJECT. Create a new sandbox account to start again.
              </p>
            ) : null}
            <AutoRefresh active={company.kybStatus === "pending"} />
          </section>

          <section className="fyn-card min-w-0 rounded-card p-6 sm:p-8">
            <span className="eyebrow">Receiving wallet</span>
            {company.managedWallet ? (
              <>
                <p className="mt-4 text-[14px] text-ink-muted">
                  Locks deliver from and pay out to this {productName()}-held sandbox wallet. It
                  pays the deposit and fee in USDC when a lock is created, and the delivery at
                  settlement.
                </p>
                <p className="font-mono-ui mt-4 text-[13px] break-all text-ink">
                  {explorer ? (
                    <a
                      href={`${explorer}/address/${company.managedWallet}`}
                      target="_blank"
                      rel="noreferrer"
                      className="underline decoration-white/30 underline-offset-4 hover:decoration-white"
                    >
                      {company.managedWallet}
                    </a>
                  ) : (
                    company.managedWallet
                  )}
                </p>
                <dl className="mt-5 border-t border-line text-[14px]">
                  <Row
                    label="Test USDC"
                    value={
                      balances ? (
                        <Money value={usdc(balances.usdc)} display="code" />
                      ) : (
                        "Unavailable"
                      )
                    }
                  />
                  <Row
                    label="Test EURC"
                    value={
                      balances ? (
                        <Money value={eurc(balances.eurc)} display="code" />
                      ) : (
                        "Unavailable"
                      )
                    }
                  />
                  <Row label="Chain" value={config.chain.name} />
                </dl>
                <FaucetButton />
              </>
            ) : (
              <p className="mt-4 text-[14px] text-ink-muted">
                This company has no {productName()}-held sandbox wallet, so the app cannot sign for
                it.
              </p>
            )}
          </section>
        </div>
      ) : null}

      <section className="mt-6 max-w-2xl text-[13px] text-ink-dim">
        {who?.kind === "google" ? (
          <>
            Signed in as {who.email}, in {who.organisation}.
          </>
        ) : (
          <>
            Signed in with a sandbox key ending in{" "}
            <span className="font-mono-ui">…{who?.kind === "key" ? who.hint : ""}</span>.
          </>
        )}
      </section>
    </>
  );
}

function kybText(s: string) {
  return s === "approved"
    ? "Approved; ready to lock"
    : s === "pending"
      ? "In progress"
      : s === "rejected"
        ? "Rejected"
        : "Not started";
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-3 last:border-0">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right text-ink">{value}</dd>
    </div>
  );
}

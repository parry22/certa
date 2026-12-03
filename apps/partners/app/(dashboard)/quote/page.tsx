import type { Metadata } from "next";
import Link from "next/link";
import { ErrorNote } from "../../../components/error-note";
import { PageHead } from "../../../components/page-head";
import { call, collect, requireSession } from "../../../lib/certa";
import { FACTS } from "../../../lib/facts";
import { formatTenor, usdWhole } from "../../../lib/format";
import { QuoteForm, type CustomerOption } from "./quote-form";

export const metadata: Metadata = { title: "Quote" };

export default async function QuotePage({
  searchParams,
}: {
  searchParams: Promise<{ customer?: string }>;
}) {
  const { customer } = await searchParams;
  const { certa } = await requireSession();
  const customers = await call(() => collect((p) => certa.customers.list(p), 500));
  const options: CustomerOption[] = customers.ok
    ? customers.data.items.map((c) => ({
        id: c.id,
        name: c.name,
        kybStatus: c.kybStatus,
        managedWallet: c.managedWallet ?? null,
      }))
    : [];
  const preselect =
    options.find((o) => o.id === customer)?.id ??
    options.find((o) => o.kybStatus === "approved")?.id ??
    options[0]?.id ??
    "";

  return (
    <>
      <PageHead eyebrow="Quote" title="Quote and lock for a customer">
        <p>
          A firm rate for {FACTS.quoteTtlSeconds} seconds, from {formatTenor(FACTS.minTenorSeconds)}{" "}
          to {formatTenor(FACTS.maxTenorSeconds)}, up to {usdWhole(BigInt(FACTS.maxPerLockMinor))} a
          lock. Add your markup, 0–5%; it is paid to you when the lock is created.
        </p>
      </PageHead>
      {customers.ok ? null : <ErrorNote error={customers.error} />}
      {customers.ok && options.length === 0 ? (
        <p className="fyn-card rounded-card p-6 text-[14px] text-ink-muted">
          No customers yet.{" "}
          <Link href="/customers" className="text-ink underline underline-offset-2">
            Add a customer
          </Link>{" "}
          and start their KYB checks first.
        </p>
      ) : (
        <QuoteForm
          customers={options}
          preselect={preselect}
          name={FACTS.name}
          maxPerLockMinor={FACTS.maxPerLockMinor}
        />
      )}
    </>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ErrorNote } from "../../../../components/error-note";
import { PageHead, Section } from "../../../../components/page-head";
import { KybBadge } from "../../../../components/status";
import { call, requireSession } from "../../../../lib/certa";
import { addressUrl, CHAIN_ID } from "../../../../lib/facts";
import { formatUtc } from "../../../../lib/format";
import { docs } from "../../../../lib/links";
import { isUuid } from "../../../../lib/validate";
import { FundForm, KybForm, TokenForm } from "../forms";

export const metadata: Metadata = { title: "Customer" };

function Address({ address }: { address: string }) {
  const href = addressUrl(CHAIN_ID, address);
  const code = <code className="font-mono-ui text-[12.5px] break-all">{address}</code>;
  return href ? (
    <a href={href} className="underline-offset-2 hover:underline" target="_blank" rel="noreferrer">
      {code}
    </a>
  ) : (
    code
  );
}

export default async function CustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const { id } = await params;
  const { created } = await searchParams;
  const { certa } = await requireSession();
  if (!isUuid(id)) notFound();
  const r = await call(() => certa.customers.get(id));
  if (!r.ok) {
    return (
      <>
        <Link href="/customers" className="text-[14px] text-ink-muted hover:text-ink">
          ← Customers
        </Link>
        <ErrorNote error={r.error} />
      </>
    );
  }
  const c = r.data;
  const approved = c.kybStatus === "approved";

  return (
    <>
      <Link href="/customers" className="text-[14px] text-ink-muted hover:text-ink">
        ← Customers
      </Link>
      <PageHead
        eyebrow="Customer"
        title={c.name}
        actions={
          <>
            <Link href={`/quote?customer=${c.id}`} className="fyn-pill-light">
              Quote for this customer
            </Link>
            <Link href={`/locks?customer=${c.id}`} className="fyn-pill-dark">
              Locks
            </Link>
          </>
        }
      >
        {created ? <p className="text-positive">Customer created.</p> : null}
      </PageHead>

      <Section title="Details" aside={<KybBadge status={c.kybStatus} />}>
        <dl className="grid gap-x-8 text-[14px] sm:grid-cols-2">
          {[
            [
              "Id",
              <code key="id" className="font-mono-ui text-[12.5px] break-all">
                {c.id}
              </code>,
            ],
            ["Your reference", c.externalId ?? "—"],
            ["Country", c.country],
            ["Mode", c.mode === "test" ? "Sandbox" : "Live"],
            ["Added", formatUtc(c.createdAt)],
          ].map(([label, value]) => (
            <div
              key={String(label)}
              className="flex min-w-0 justify-between gap-4 border-b border-line py-3"
            >
              <dt className="shrink-0 text-ink-muted">{label}</dt>
              <dd className="min-w-0 text-right text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title="Wallets">
        <ul className="flex flex-col gap-3 text-[14px]">
          {c.managedWallet ? (
            <li className="flex flex-col gap-1">
              <span className="eyebrow">Sandbox wallet (managed)</span>
              <Address address={c.managedWallet} />
            </li>
          ) : null}
          {c.wallets.map((w) => (
            <li key={w} className="flex flex-col gap-1">
              <span className="eyebrow">Customer&apos;s wallet</span>
              <Address address={w} />
            </li>
          ))}
        </ul>
        {c.managedWallet ? (
          <div className="mt-5 border-t border-line pt-5">
            <p className="mb-3 text-[14px] text-ink-muted">
              Managed locks pay the deposit, fee and markup from this wallet. The sandbox faucet
              sends test USDC (and test EURC if you ask) once a day per organisation.
            </p>
            <FundForm customerId={c.id} />
          </div>
        ) : null}
      </Section>

      <Section title="KYB checks" aside={<KybBadge status={c.kybStatus} />}>
        {approved ? (
          <p className="text-[14px] text-ink-muted">Approved: this customer can lock.</p>
        ) : c.kybStatus === "pending" ? (
          <p className="text-[14px] text-ink-muted">
            In review. The mock checks decide a few seconds after they start on the hosted sandbox,
            and up to 5 minutes on a local API (a company name containing REJECT is rejected);{" "}
            <Link href={`/customers/${c.id}`} className="text-ink underline underline-offset-2">
              refresh
            </Link>{" "}
            to see the result, or subscribe a webhook to{" "}
            <code className="font-mono-ui">customer.kyb_updated</code>.
          </p>
        ) : (
          <>
            <p className="mb-4 text-[14px] text-ink-muted">
              {c.kybStatus === "rejected"
                ? "The checks were rejected. Correct the details and start them again."
                : "Start the checks before the customer's first lock."}
            </p>
            <KybForm
              customerId={c.id}
              company={c.name}
              country={c.country}
              again={c.kybStatus === "rejected"}
            />
          </>
        )}
      </Section>

      <Section title="Lock button token">
        <p className="mb-4 text-[14px] text-ink-muted">
          The embeddable Lock button runs in your customer&apos;s browser with a short-lived
          customer token, tied to this customer and one page origin. Your API key never reaches the
          page.{" "}
          <a href={docs("/guides/lock-button")} className="text-ink underline underline-offset-2">
            Lock button guide
          </a>
        </p>
        <TokenForm customerId={c.id} />
      </Section>
    </>
  );
}

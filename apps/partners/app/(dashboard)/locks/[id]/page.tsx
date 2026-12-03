import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { fromMinorString } from "@certa/money";
import { LockSummary, Money } from "@certa/ui";
import { ErrorNote } from "../../../../components/error-note";
import { PageHead, Section } from "../../../../components/page-head";
import { LockStatusBadge } from "../../../../components/status";
import { call, requireSession } from "../../../../lib/certa";
import { addressUrl, FACTS, txUrl } from "../../../../lib/facts";
import { formatUtc, legs, rateLabel } from "../../../../lib/format";
import { isUuid } from "../../../../lib/validate";

export const metadata: Metadata = { title: "Lock" };

function Hex({ value, href }: { value: string; href: string | null }) {
  const code = <code className="font-mono-ui text-[12.5px] break-all">{value}</code>;
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="underline underline-offset-2 hover:text-ink"
    >
      {code}
    </a>
  ) : (
    code
  );
}

function Rows({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="text-[14px]">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="flex flex-col gap-1 border-b border-line py-3 last:border-0 sm:flex-row sm:justify-between sm:gap-6"
        >
          <dt className="shrink-0 text-ink-muted">{label}</dt>
          <dd className="min-w-0 text-ink sm:text-right">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export default async function LockPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const { id } = await params;
  const { created } = await searchParams;
  if (!isUuid(id)) notFound();
  const { certa } = await requireSession();
  const r = await call(() => certa.locks.get(id));
  const back = (
    <Link href="/locks" className="text-[14px] text-ink-muted hover:text-ink">
      ← Locks
    </Link>
  );
  if (!r.ok) {
    return (
      <>
        {back}
        <ErrorNote error={r.error} />
      </>
    );
  }
  const l = r.data;
  const customer = await call(() => certa.customers.get(l.customerId));
  const { deliver, receive } = legs(l.side);
  const chainId = l.chain.chainId;

  return (
    <>
      {back}
      <PageHead eyebrow="Lock" title={`Lock ${l.id.slice(0, 8)}`}>
        {created ? (
          <p className="text-positive">
            Lock created.{" "}
            {l.status === "pending"
              ? "It turns active once the chain confirms it; refresh in a moment."
              : null}
          </p>
        ) : null}
      </PageHead>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-6">
          <LockSummary
            eyebrow={l.mode === "test" ? "Sandbox lock" : "Lock"}
            status={<LockStatusBadge status={l.status} />}
            headline="Customer receives, guaranteed"
            amount={<Money value={fromMinorString(l.receiveAmount, receive)} />}
            rate={rateLabel(l.rate)}
            fee={<Money value={fromMinorString(l.fee, "USDC")} display="code" />}
            deposit={<Money value={fromMinorString(l.deposit, "USDC")} display="code" />}
            settles={formatUtc(l.maturity)}
            counterparty={`${FACTS.name} (${l.mode === "test" ? "sandbox, Arc testnet" : "Arc"})`}
            extra={[
              {
                label: "Customer delivers",
                value: <Money value={fromMinorString(l.deliverAmount, deliver)} display="code" />,
              },
              {
                label: "Your markup",
                value: <Money value={fromMinorString(l.partnerMarkup, "USDC")} display="code" />,
              },
            ]}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-6">
          <Section title="Terms">
            <Rows
              rows={[
                [
                  "Customer",
                  <Link
                    key="c"
                    href={`/customers/${l.customerId}`}
                    className="underline underline-offset-2"
                  >
                    {customer.ok ? customer.data.name : l.customerId}
                  </Link>,
                ],
                [
                  "Pair",
                  `${l.pair} · ${l.side === "sell_base" ? "customer sells USDC" : "customer buys USDC"}`,
                ],
                [
                  "USDC notional",
                  <Money key="n" value={fromMinorString(l.usdcNotional, "USDC")} display="code" />,
                ],
                [
                  "Reference",
                  l.reference ? (
                    <span key="ref" className="break-words">
                      {l.reference}
                    </span>
                  ) : (
                    <span key="ref" className="text-ink-dim">
                      None
                    </span>
                  ),
                ],
                ["Created", formatUtc(l.createdAt)],
                ["Opened on-chain", formatUtc(l.openedAt)],
                ["Matures", formatUtc(l.maturity)],
                ["Closed", formatUtc(l.closedAt)],
                [
                  "Quote",
                  <code key="q" className="font-mono-ui text-[12.5px] break-all">
                    {l.quoteId}
                  </code>,
                ],
              ]}
            />
          </Section>
          <Section title="On-chain">
            <Rows
              rows={[
                ["Chain id", String(chainId)],
                [
                  "Lock id (LockManager)",
                  l.chain.lockId ? (
                    <code key="i" className="font-mono-ui text-[12.5px] break-all">
                      {l.chain.lockId}
                    </code>
                  ) : (
                    "Not on-chain yet"
                  ),
                ],
                [
                  "Create transaction",
                  l.chain.createTx ? (
                    <Hex
                      key="ct"
                      value={l.chain.createTx}
                      href={txUrl(chainId, l.chain.createTx)}
                    />
                  ) : (
                    "—"
                  ),
                ],
                [
                  "Close transaction",
                  l.chain.closeTx ? (
                    <Hex key="cl" value={l.chain.closeTx} href={txUrl(chainId, l.chain.closeTx)} />
                  ) : (
                    "—"
                  ),
                ],
                ["Wallet", <Hex key="w" value={l.wallet} href={addressUrl(chainId, l.wallet)} />],
                [
                  "Receiver",
                  <Hex key="r" value={l.receiver} href={addressUrl(chainId, l.receiver)} />,
                ],
              ]}
            />
          </Section>
        </div>
      </div>
    </>
  );
}

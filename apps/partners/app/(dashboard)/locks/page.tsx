import type { Metadata } from "next";
import Link from "next/link";
import { fromMinorString } from "@certa/money";
import type { Lock } from "@certa/sdk";
import { Money, Table } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import { PageHead } from "../../../components/page-head";
import { LockStatusBadge, lockStatusLabel, LOCK_STATUSES } from "../../../components/status";
import { call, collect, requireSession } from "../../../lib/certa";
import { formatUtc, legs, rateLabel } from "../../../lib/format";
import { isUuid } from "../../../lib/validate";

export const metadata: Metadata = { title: "Locks" };

const selectCls =
  "h-10 w-full rounded-lg border border-white/[0.12] bg-paper px-3 text-[14px] text-ink outline-none focus:border-white/40";

export default async function Locks({
  searchParams,
}: {
  searchParams: Promise<{ customer?: string; status?: string; after?: string }>;
}) {
  const sp = await searchParams;
  const customerId = sp.customer && isUuid(sp.customer) ? sp.customer : undefined;
  const status = LOCK_STATUSES.find((s) => s === sp.status);
  const after = sp.after && isUuid(sp.after) ? sp.after : undefined;
  const { certa } = await requireSession();
  const [page, customers] = await Promise.all([
    call(() =>
      certa.locks.list({
        limit: 25,
        ...(customerId ? { customerId } : {}),
        ...(status ? { status } : {}),
        ...(after ? { startingAfter: after } : {}),
      }),
    ),
    call(() => collect((p) => certa.customers.list(p), 500)),
  ]);
  const names = new Map(customers.ok ? customers.data.items.map((c) => [c.id, c.name]) : []);
  const filters = new URLSearchParams({
    ...(customerId ? { customer: customerId } : {}),
    ...(status ? { status } : {}),
  });
  const pageHref = (cursor?: string) => {
    const q = new URLSearchParams(filters);
    if (cursor) q.set("after", cursor);
    const s = q.toString();
    return s ? `/locks?${s}` : "/locks";
  };

  return (
    <>
      <PageHead
        eyebrow="Locks"
        title="Locks"
        actions={
          <Link href="/quote" className="fyn-pill-light">
            New quote
          </Link>
        }
      >
        <p>Every lock your customers have made, newest first.</p>
      </PageHead>

      <form method="get" className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="f-customer" className="eyebrow">
            Customer
          </label>
          <select
            id="f-customer"
            name="customer"
            defaultValue={customerId ?? ""}
            className={selectCls}
          >
            <option value="">All customers</option>
            {customers.ok
              ? customers.data.items.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))
              : null}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="f-status" className="eyebrow">
            Status
          </label>
          <select id="f-status" name="status" defaultValue={status ?? ""} className={selectCls}>
            <option value="">Any status</option>
            {LOCK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {lockStatusLabel(s)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-3">
          <button type="submit" className="fyn-pill-dark h-10">
            Filter
          </button>
          {customerId || status ? (
            <Link href="/locks" className="fyn-pill-dark h-10">
              Clear
            </Link>
          ) : null}
        </div>
      </form>

      {page.ok ? (
        <div className="flex flex-col gap-3">
          <Table<Lock>
            caption="Locks"
            rows={page.data.data}
            rowKey={(l) => l.id}
            empty={customerId || status ? "No locks match these filters." : "No locks yet."}
            columns={[
              {
                key: "created",
                header: "Created",
                cell: (l) => (
                  <Link
                    href={`/locks/${l.id}`}
                    className="whitespace-nowrap underline-offset-2 hover:underline"
                  >
                    {formatUtc(l.createdAt)}
                  </Link>
                ),
              },
              {
                key: "customer",
                header: "Customer",
                cell: (l) => (
                  <Link href={`/customers/${l.customerId}`} className="hover:underline">
                    {names.get(l.customerId) ?? l.customerId.slice(0, 8)}
                  </Link>
                ),
              },
              {
                key: "status",
                header: "Status",
                cell: (l) => <LockStatusBadge status={l.status} />,
              },
              {
                key: "receives",
                header: "Receives",
                numeric: true,
                cell: (l) => (
                  <Money
                    value={fromMinorString(l.receiveAmount, legs(l.side).receive)}
                    display="code"
                  />
                ),
              },
              {
                key: "rate",
                header: "Rate",
                cell: (l) => <span className="tabular whitespace-nowrap">{rateLabel(l.rate)}</span>,
              },
              {
                key: "markup",
                header: "Your markup",
                numeric: true,
                cell: (l) => (
                  <Money value={fromMinorString(l.partnerMarkup, "USDC")} display="code" />
                ),
              },
              {
                key: "maturity",
                header: "Settles",
                cell: (l) => <span className="whitespace-nowrap">{formatUtc(l.maturity)}</span>,
              },
            ]}
          />
          <div className="flex gap-3">
            {after ? (
              <Link href={pageHref()} className="fyn-pill-dark h-9 px-4 text-[13px]">
                First page
              </Link>
            ) : null}
            {page.data.hasMore && page.data.nextCursor ? (
              <Link
                href={pageHref(page.data.nextCursor)}
                className="fyn-pill-dark h-9 px-4 text-[13px]"
              >
                Next page
              </Link>
            ) : null}
          </div>
        </div>
      ) : (
        <ErrorNote error={page.error} />
      )}
    </>
  );
}

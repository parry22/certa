import type { Metadata } from "next";
import Link from "next/link";
import { Table } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import { PageHead, Section } from "../../../components/page-head";
import { KybBadge } from "../../../components/status";
import { call, requireSession } from "../../../lib/certa";
import { formatUtc, shortHex } from "../../../lib/format";
import { isUuid } from "../../../lib/validate";
import { NewCustomerForm } from "./forms";

export const metadata: Metadata = { title: "Customers" };

export default async function Customers({
  searchParams,
}: {
  searchParams: Promise<{ after?: string }>;
}) {
  const { after } = await searchParams;
  const { certa } = await requireSession();
  const page = await call(() =>
    certa.customers.list({
      limit: 25,
      ...(after && isUuid(after) ? { startingAfter: after } : {}),
    }),
  );

  return (
    <>
      <PageHead eyebrow="Customers" title="Your customers">
        <p>
          The businesses you lock rates for. Each needs KYB approval before its first lock, and a
          wallet that delivers and receives.
        </p>
      </PageHead>

      {page.ok ? (
        <div className="flex flex-col gap-3">
          <Table
            caption="Customers"
            rows={page.data.data}
            rowKey={(c) => c.id}
            empty="No customers yet. Add your first below."
            columns={[
              {
                key: "name",
                header: "Name",
                cell: (c) => (
                  <Link
                    href={`/customers/${c.id}`}
                    className="font-medium underline-offset-2 hover:underline"
                  >
                    {c.name}
                  </Link>
                ),
              },
              { key: "country", header: "Country", cell: (c) => c.country },
              { key: "kyb", header: "KYB", cell: (c) => <KybBadge status={c.kybStatus} /> },
              {
                key: "wallet",
                header: "Wallet",
                cell: (c) => {
                  const w = c.managedWallet ?? c.wallets[0];
                  return w ? (
                    <code className="font-mono-ui text-[12px] text-ink-muted">{shortHex(w)}</code>
                  ) : (
                    "—"
                  );
                },
              },
              { key: "created", header: "Added", cell: (c) => formatUtc(c.createdAt) },
            ]}
          />
          <div className="flex gap-3 text-[14px]">
            {after ? (
              <Link href="/customers" className="fyn-pill-dark h-9 px-4 text-[13px]">
                First page
              </Link>
            ) : null}
            {page.data.hasMore && page.data.nextCursor ? (
              <Link
                href={`/customers?after=${page.data.nextCursor}`}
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

      <Section title="Add a customer">
        <NewCustomerForm />
      </Section>
    </>
  );
}

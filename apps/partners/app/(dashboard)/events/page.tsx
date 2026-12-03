import type { Metadata } from "next";
import Link from "next/link";
import { ErrorNote } from "../../../components/error-note";
import { PageHead } from "../../../components/page-head";
import { call, requireSession } from "../../../lib/certa";
import { EVENT_TYPES, isEventType } from "../../../lib/events";
import { formatUtc } from "../../../lib/format";
import { isUuid } from "../../../lib/validate";
import { ReplayButton } from "./replay-button";

export const metadata: Metadata = { title: "Events" };

const selectCls =
  "h-10 w-full rounded-lg border border-white/[0.12] bg-paper px-3 text-[14px] text-ink outline-none focus:border-white/40";

/** What an event is about, from its payload, as a link where the dashboard has a page for it. */
function Subject({ data }: { data: Record<string, unknown> }) {
  const id = typeof data.id === "string" && isUuid(data.id) ? data.id : null;
  if (!id) return null;
  const isLock = typeof data.quoteId === "string" && "chain" in data;
  const isCustomer = "kybStatus" in data;
  const isKyb = typeof data.customerId === "string" && "status" in data && !isLock;
  if (isLock)
    return (
      <Link href={`/locks/${id}`} className="underline underline-offset-2">
        Lock {id.slice(0, 8)}
      </Link>
    );
  if (isCustomer)
    return (
      <Link href={`/customers/${id}`} className="underline underline-offset-2">
        Customer {id.slice(0, 8)}
      </Link>
    );
  if (isKyb && typeof data.customerId === "string" && isUuid(data.customerId)) {
    return (
      <Link href={`/customers/${data.customerId}`} className="underline underline-offset-2">
        Customer {data.customerId.slice(0, 8)}
      </Link>
    );
  }
  return <code className="font-mono-ui text-[12px]">{id.slice(0, 8)}</code>;
}

export default async function Events({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; after?: string }>;
}) {
  const sp = await searchParams;
  const type = isEventType(sp.type) ? sp.type : undefined;
  const after = sp.after && isUuid(sp.after) ? sp.after : undefined;
  const { certa } = await requireSession();
  const page = await call(() =>
    certa.events.list({
      limit: 25,
      ...(type ? { type } : {}),
      ...(after ? { startingAfter: after } : {}),
    }),
  );
  const href = (cursor?: string) => {
    const q = new URLSearchParams({
      ...(type ? { type } : {}),
      ...(cursor ? { after: cursor } : {}),
    });
    const s = q.toString();
    return s ? `/events?${s}` : "/events";
  };

  return (
    <>
      <PageHead
        eyebrow="Events"
        title="Events log"
        actions={
          <Link href="/webhooks" className="fyn-pill-dark">
            Webhook endpoints
          </Link>
        }
      >
        <p>
          Everything that happened in your organisation, newest first, with the payload your
          endpoints received. Replay sends an event again to the endpoints subscribed to its type.
        </p>
      </PageHead>

      <form method="get" className="grid gap-3 sm:grid-cols-[minmax(0,20rem)_auto] sm:items-end">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="f-type" className="eyebrow">
            Type
          </label>
          <select id="f-type" name="type" defaultValue={type ?? ""} className={selectCls}>
            <option value="">All types</option>
            {EVENT_TYPES.map((e) => (
              <option key={e.type} value={e.type}>
                {e.type}
              </option>
            ))}
          </select>
        </div>
        <div>
          <button type="submit" className="fyn-pill-dark h-10">
            Filter
          </button>
        </div>
      </form>

      {page.ok ? (
        <div className="flex flex-col gap-3">
          {page.data.data.length === 0 ? (
            <p className="fyn-card rounded-card p-6 text-[14px] text-ink-muted">
              No events{type ? ` of type ${type}` : ""} yet. They appear as customers are checked
              and locks are created.
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {page.data.data.map((e) => (
                <li key={e.id} className="fyn-card min-w-0 rounded-card p-4 sm:p-5">
                  <details>
                    <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <code className="font-mono-ui text-[13px] text-ink">{e.type}</code>
                      <span className="text-[13px] text-ink-muted">{formatUtc(e.createdAt)}</span>
                    </summary>
                    <div className="mt-4 flex flex-col gap-4 border-t border-line pt-4">
                      <p className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-muted">
                        <span>
                          Event <code className="font-mono-ui break-all">{e.id}</code>
                        </span>
                        <Subject data={e.data} />
                      </p>
                      <pre className="font-mono-ui max-h-96 overflow-auto rounded-lg border border-line bg-paper p-4 text-[12px] leading-relaxed whitespace-pre-wrap break-all text-ink-muted">
                        <code>{JSON.stringify(e, null, 2)}</code>
                      </pre>
                      <ReplayButton id={e.id} />
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-3">
            {after ? (
              <Link href={href()} className="fyn-pill-dark h-9 px-4 text-[13px]">
                First page
              </Link>
            ) : null}
            {page.data.hasMore && page.data.nextCursor ? (
              <Link
                href={href(page.data.nextCursor)}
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

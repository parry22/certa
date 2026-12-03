import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Badge, Table, cn, type Column } from "@certa/ui";
import { Notice } from "../../../components/notice";
import { listSiteInterest, problemMessage, type ProblemReason } from "../../../lib/admin-api";
import { formatCount, formatDateTime } from "../../../lib/format";
import { EXPIRED_PATH, requireSession } from "../../../lib/session";
import {
  INTEREST_KINDS,
  isInterestKind,
  type InterestKind,
  type SiteInterest,
} from "../../../lib/types";

export const metadata: Metadata = { title: "Waitlists and demos" };

const PAGE_SIZE = 50;

const KIND_LABEL: Record<InterestKind, string> = {
  runway: "Runway",
  pool: "Pool",
  demo: "Demo",
  partners: "Partners",
};

const EXPORT_REASONS: readonly ProblemReason[] = [
  "disabled",
  "unreachable",
  "missing",
  "rejected",
  "failed",
];

const text = (v: string | null) => (v ? v : <span className="text-ink-dim">—</span>);

const columns: Column<SiteInterest>[] = [
  {
    key: "createdAt",
    header: "Received",
    cell: (r) => <span className="whitespace-nowrap">{formatDateTime(r.createdAt)}</span>,
  },
  {
    key: "kind",
    header: "Kind",
    cell: (r) => (
      <Badge tone={r.kind === "demo" ? "accent" : "neutral"}>
        {isInterestKind(r.kind) ? KIND_LABEL[r.kind] : r.kind}
      </Badge>
    ),
  },
  {
    key: "email",
    header: "Email",
    cell: (r) => <span className="block min-w-[12rem] break-all">{r.email}</span>,
  },
  {
    key: "company",
    header: "Company",
    cell: (r) => <span className="block min-w-[8rem]">{text(r.company)}</span>,
  },
  {
    key: "volume",
    header: "Volume",
    cell: (r) => <span className="whitespace-nowrap">{text(r.volume)}</span>,
  },
  {
    key: "message",
    header: "Message",
    cell: (r) => (
      <p
        className="min-w-[16rem] max-w-[28rem] text-[13px] leading-snug break-words whitespace-pre-line text-ink-muted"
        title={r.message ?? undefined}
      >
        {r.message ? r.message : <span className="text-ink-dim">—</span>}
      </p>
    ),
  },
  { key: "locale", header: "Locale", cell: (r) => text(r.locale) },
  {
    key: "source",
    header: "Source",
    cell: (r) => <span className="block max-w-[12rem] break-all">{text(r.source)}</span>,
  },
];

function href(kind: InterestKind | null, cursor?: string | null) {
  const p = new URLSearchParams();
  if (kind) p.set("kind", kind);
  if (cursor) p.set("cursor", cursor);
  const q = p.toString();
  return q ? `/interest?${q}` : "/interest";
}

function FilterLink({ active, to, children }: { active: boolean; to: string; children: string }) {
  return (
    <Link
      href={to}
      aria-current={active ? "page" : undefined}
      className={cn(
        "inline-flex h-8 items-center rounded-full border px-3.5 text-[13px] whitespace-nowrap transition-colors duration-150",
        active
          ? "border-white bg-white text-accent-ink"
          : "border-line-strong text-ink-muted hover:border-white/30 hover:text-ink",
      )}
    >
      {children}
    </Link>
  );
}

export default async function InterestPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await requireSession();
  const sp = await searchParams;
  const kind = isInterestKind(sp.kind) ? sp.kind : null;
  const cursor = typeof sp.cursor === "string" && sp.cursor !== "" ? sp.cursor : null;
  const exportError = EXPORT_REASONS.find((r) => r === sp.exportError) ?? null;

  const res = await listSiteInterest(token, { kind, limit: PAGE_SIZE, cursor });
  if (!res.ok && res.error.reason === "unauthorized") redirect(EXPIRED_PATH);

  const exportHref = `/interest/export${kind ? `?kind=${kind}` : ""}`;

  return (
    <div className="flex flex-col gap-8">
      <section className="fyn-enter-1 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl">
          <span className="eyebrow">Site interest</span>
          <h1 className="fyn-h2 mt-4 text-ink">Waitlists and demo requests</h1>
          <p className="mt-3 text-[15px] leading-relaxed text-ink-muted">
            Everyone who joined a waitlist or asked for a demo on the site, newest first.
          </p>
        </div>
        {/* A plain link: a prefetch must never start an export. */}
        <a href={exportHref} className="fyn-pill-dark self-start sm:self-auto" download>
          Download CSV{kind ? ` (${KIND_LABEL[kind]})` : ""}
        </a>
      </section>

      {exportError ? (
        <Notice tone="negative" title="The CSV download failed.">
          {problemMessage(exportError)}
        </Notice>
      ) : null}

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by kind">
        <FilterLink active={kind === null} to={href(null)}>
          All
        </FilterLink>
        {INTEREST_KINDS.map((k) => (
          <FilterLink key={k} active={kind === k} to={href(k)}>
            {KIND_LABEL[k]}
          </FilterLink>
        ))}
      </div>

      {!res.ok ? (
        <Notice tone="negative" title="Could not load sign-ups.">
          {res.error.message}
        </Notice>
      ) : (
        <div className="fyn-enter-2 flex min-w-0 flex-col gap-4">
          <Table
            columns={columns}
            rows={res.data.data}
            rowKey={(r) => r.id}
            caption="Waitlist sign-ups and demo requests"
            empty={
              cursor
                ? "No more sign-ups."
                : kind
                  ? `No ${KIND_LABEL[kind].toLowerCase()} sign-ups yet.`
                  : "No sign-ups yet."
            }
          />
          <div className="flex flex-wrap items-center justify-between gap-3 text-[14px]">
            <p className="text-ink-muted">
              {formatCount(res.data.data.length)} on this page
              {cursor ? " (not the first page)" : ""}.
            </p>
            <div className="flex gap-2">
              {cursor ? (
                <Link href={href(kind)} className="fyn-pill-dark">
                  First page
                </Link>
              ) : null}
              {res.data.nextCursor ? (
                <Link href={href(kind, res.data.nextCursor)} className="fyn-pill-dark">
                  Next page{" "}
                  <span className="fyn-chevron" aria-hidden="true">
                    ›
                  </span>
                </Link>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

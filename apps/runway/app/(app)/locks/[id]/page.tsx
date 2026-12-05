import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { productName } from "@certa/config";
import { WeaveOSError, type Lock, type SettlementPreview } from "@weaveos/sdk";
import { Money } from "@certa/ui";
import { AutoRefresh } from "../../../../components/auto-refresh";
import { ErrorNote } from "../../../../components/error-note";
import { LocalTime } from "../../../../components/local-time";
import { Terms } from "../../../../components/quote-terms";
import { LockStatus } from "../../../../components/status";
import { requireCerta } from "../../../../lib/certa";
import { appLimits, counterpartyLabel, explorerFor } from "../../../../lib/config";
import { toUserError } from "../../../../lib/errors";
import { rateText, receiveMoney, shortHash, usdc } from "../../../../lib/format";
import { describeTenor } from "../../../../lib/tenor";
import type { UserError } from "../../../../lib/types";
import { LockActions } from "./lock-actions";
import { WindowPanel, type DrawdownRow } from "./window-panel";

export const metadata: Metadata = { title: "Lock" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function LockPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const certa = await requireCerta(`/locks/${id}`);

  let lock: Lock;
  try {
    lock = await certa.locks.get(id);
  } catch (e) {
    if (e instanceof WeaveOSError && e.code === "NOT_FOUND") notFound();
    return <ErrorNote error={toUserError(e)} />;
  }

  const now = Date.now();
  const open = lock.status === "active" || lock.status === "pending";
  const matured = Date.parse(lock.maturity) <= now;
  const explorer = explorerFor(lock.chain.chainId);
  const tenor = Math.round((Date.parse(lock.maturity) - Date.parse(lock.createdAt)) / 1000);

  // Mark to market: today's spot from the indicative rates, then the API's own comparison.
  let mtm: { spot: string; preview: SettlementPreview } | null = null;
  let mtmError: UserError | null = null;
  if (open) {
    try {
      const limits = appLimits();
      const left = Math.floor((Date.parse(lock.maturity) - now) / 1000);
      const rates = await certa.rates.get({
        pair: "USDC/EURC",
        side: lock.side,
        usdcNotional: lock.usdcNotional,
        tenorSeconds: Math.min(limits.maxTenorSeconds, Math.max(limits.minTenorSeconds, left)),
      });
      mtm = { spot: rates.spot, preview: await certa.locks.preview(lock.id, rates.spot) };
    } catch (e) {
      mtmError = toUserError(e);
    }
  }

  // Window locks: the drawdowns the chain has confirmed (the first page is plenty here).
  let drawdowns: DrawdownRow[] = [];
  if (lock.window && lock.window.drawdowns > 0) {
    try {
      drawdowns = (await certa.locks.drawdowns(lock.id, { limit: 50 })).data;
    } catch {
      // The panel still shows the totals from the lock itself.
    }
  }

  const gain = mtm ? BigInt(mtm.preview.gainVsMarket) : 0n;
  const txLink = (hash: string) =>
    explorer ? (
      <a
        href={`${explorer}/tx/${hash}`}
        target="_blank"
        rel="noreferrer"
        className="font-mono-ui underline decoration-white/30 underline-offset-4 hover:decoration-white"
      >
        {shortHash(hash)}
      </a>
    ) : (
      <span className="font-mono-ui">{shortHash(hash)}</span>
    );

  return (
    <>
      <Link href="/locks" className="text-[13px] text-ink-muted hover:text-ink">
        ‹ Exposure map
      </Link>
      <div className="mt-6 grid gap-6 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-6">
          <Terms
            t={lock}
            eyebrow={`Lock · ${describeTenor(tenor > 0 ? tenor : 0)}`}
            status={<LockStatus status={lock.status} maturity={lock.maturity} now={now} />}
            counterparty={counterpartyLabel(productName())}
            extra={[
              ...(lock.window
                ? [
                    {
                      label: "Use the rate from",
                      value: <LocalTime iso={lock.window.windowStart} />,
                    },
                  ]
                : []),
              ...(lock.reference
                ? [
                    {
                      label: "Reference",
                      value: <span className="break-words">{lock.reference}</span>,
                    },
                  ]
                : []),
              { label: "Created", value: <LocalTime iso={lock.createdAt} /> },
              ...(lock.closedAt
                ? [{ label: "Closed", value: <LocalTime iso={lock.closedAt} /> }]
                : []),
            ]}
            note={
              lock.status === "pending"
                ? "Waiting for the chain to confirm the lock. This page refreshes on its own."
                : undefined
            }
          />
          <AutoRefresh active={lock.status === "pending"} />
        </div>

        <div className="flex min-w-0 flex-col gap-6 lg:col-span-6">
          {lock.window ? (
            <WindowPanel
              lockId={lock.id}
              side={lock.side}
              active={lock.status === "active"}
              maturity={lock.maturity}
              window={lock.window}
              rows={drawdowns}
              explorer={explorer}
            />
          ) : null}
          {open ? (
            <section className="fyn-card rounded-card p-6 sm:p-7">
              <span className="eyebrow">Mark to market</span>
              {mtm ? (
                <>
                  <p className="mt-5 text-[15px] text-ink-muted">
                    {gain >= 0n ? "Gain versus today's market" : "Cost versus today's market"}
                  </p>
                  <p
                    className={`mt-1 text-3xl font-normal tracking-[-0.03em] ${gain >= 0n ? "text-positive" : "text-negative"}`}
                  >
                    {gain >= 0n ? "+" : "−"}
                    <Money value={receiveMoney(lock.side, (gain < 0n ? -gain : gain).toString())} />
                  </p>
                  <dl className="mt-5 border-t border-line text-[14px]">
                    <Row label="Locked rate" value={rateText(mtm.preview.lockedRate)} />
                    <Row label="Market rate now" value={rateText(mtm.preview.marketRate)} />
                    <Row
                      label="You receive"
                      value={
                        <Money
                          value={receiveMoney(lock.side, mtm.preview.receiveAmount)}
                          display="code"
                        />
                      }
                    />
                    <Row
                      label="Worth at market"
                      value={
                        <Money
                          value={receiveMoney(lock.side, mtm.preview.valueAtMarket)}
                          display="code"
                        />
                      }
                    />
                  </dl>
                  <p className="mt-3 text-[12px] text-ink-dim">
                    Indicative: today&apos;s spot from the API, compared with what the lock pays at
                    maturity. An early exit is priced separately, below.
                  </p>
                </>
              ) : mtmError ? (
                <ErrorNote className="mt-4" error={mtmError} />
              ) : null}
            </section>
          ) : null}

          <section className="fyn-card rounded-card p-6 sm:p-7">
            <span className="eyebrow">On-chain</span>
            <dl className="mt-4 text-[14px]">
              <Row
                label="Chain id"
                value={<span className="font-mono-ui">{lock.chain.chainId}</span>}
              />
              <Row
                label="LockManager id"
                value={<span className="font-mono-ui">{lock.chain.lockId ?? "Not yet"}</span>}
              />
              <Row
                label="Created in"
                value={lock.chain.createTx ? txLink(lock.chain.createTx) : "Not yet"}
              />
              <Row
                label="Closed in"
                value={lock.chain.closeTx ? txLink(lock.chain.closeTx) : "—"}
              />
              <Row
                label="Wallet"
                value={<span className="font-mono-ui text-[12px] break-all">{lock.wallet}</span>}
              />
              <Row
                label="Deposit held"
                value={
                  <Money
                    value={usdc(lock.window?.remaining.deposit ?? lock.deposit)}
                    display="code"
                  />
                }
              />
            </dl>
          </section>

          {lock.status === "active" ? (
            <LockActions
              lockId={lock.id}
              matured={matured}
              explorer={explorer}
              quoteTtlSeconds={appLimits().quoteTtlSeconds}
              deliver={lock.side === "sell_base" ? "USDC" : "EURC"}
            />
          ) : null}
        </div>
      </div>
    </>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-3 last:border-0">
      <dt className="shrink-0 text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right text-ink">{value}</dd>
    </div>
  );
}

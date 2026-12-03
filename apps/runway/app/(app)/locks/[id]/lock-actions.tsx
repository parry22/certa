"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { Button, Money } from "@certa/ui";
import { advanceToMaturity, confirmEarlyExit, priceEarlyExit, settleNow } from "../../../actions";
import { Countdown } from "../../../../components/countdown";
import { ErrorNote } from "../../../../components/error-note";
import { skewOf, useCountdown } from "../../../../components/use-countdown";
import { shortHash, usdc } from "../../../../lib/format";
import { isUnknownOutcomeCode } from "../../../../lib/schedule";
import type { ExitPrice, UserError } from "../../../../lib/types";

/** Refresh the page for a while after a transaction, until the indexer has caught up. */
function useWatch() {
  const router = useRouter();
  const [until, setUntil] = useState(0);
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => {
      if (Date.now() > until) {
        setUntil(0);
        return;
      }
      router.refresh();
    }, 3000);
    return () => clearInterval(t);
  }, [until, router]);
  return () => setUntil(Date.now() + 45_000);
}

const newKey = (what: string, lockId: string) => `runway-${what}-${lockId}-${crypto.randomUUID()}`;

export function LockActions({
  lockId,
  matured,
  explorer,
  quoteTtlSeconds,
  deliver,
}: {
  lockId: string;
  matured: boolean;
  explorer: string | null;
  quoteTtlSeconds: number;
  deliver: "USDC" | "EURC";
}) {
  const watch = useWatch();
  const [price, setPrice] = useState<ExitPrice | null>(null);
  const [skew, setSkew] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<{ what: string; submitted: string[]; price?: ExitPrice } | null>(
    null,
  );
  const [error, setError] = useState<UserError | null>(null);
  // The exit price went up between the preview and the confirmation: the cost the user saw.
  const [moved, setMoved] = useState<{ previous: string; cost: string } | null>(null);
  const [pending, start] = useTransition();
  const left = useCountdown(price?.expiresAt ?? null, skew);
  // One key per confirmation, kept across a retried click of the same confirmation.
  const [exitKey, setExitKey] = useState<string | null>(null);

  function getPrice() {
    setError(null);
    setMoved(null);
    setConfirming(false);
    start(async () => {
      const r = await priceEarlyExit(lockId);
      if (r.ok) {
        setSkew(skewOf(r.data.serverNow));
        setPrice(r.data);
        setExitKey(newKey("cancel", lockId));
      } else setError(r.error);
    });
  }

  function cancel() {
    if (!exitKey || !price) return;
    const key = exitKey;
    // Confirm at the price on screen or less: above it the API changes nothing.
    const maxCost = price.cost;
    setError(null);
    setMoved(null);
    start(async () => {
      const r = await confirmEarlyExit({ lockId, idempotencyKey: key, maxCost });
      if (r.ok) {
        setDone({ what: "Early exit sent", submitted: r.data.submitted, price: r.data });
        setPrice(null);
        setConfirming(false);
        watch();
      } else if (r.moved) {
        // Nothing changed. Show the new price and ask again; never confirm it on our own.
        setMoved({ previous: r.moved.previous, cost: r.moved.price?.cost ?? r.moved.cost });
        setExitKey(newKey("cancel", lockId));
        if (r.moved.price) {
          setSkew(skewOf(r.moved.price.serverNow));
          setPrice(r.moved.price);
        } else {
          setPrice(null);
          setConfirming(false);
          setError(r.error);
        }
      } else {
        setError(r.error);
        // A refusal is kept under its key by the API: a new attempt needs a new key. An
        // unknown outcome keeps the key, so the retry returns the first attempt's result.
        if (!isUnknownOutcomeCode(r.error.code)) setExitKey(newKey("cancel", lockId));
      }
    });
  }

  function advance() {
    setError(null);
    start(async () => {
      const r = await advanceToMaturity({ lockId, idempotencyKey: newKey("advance", lockId) });
      if (r.ok) {
        setDone({ what: "Maturity moved to now", submitted: r.data.submitted });
        watch();
      } else setError(r.error);
    });
  }

  function settle() {
    setError(null);
    start(async () => {
      const r = await settleNow({ lockId, idempotencyKey: newKey("settle", lockId) });
      if (r.ok) {
        setDone({ what: "Settlement sent", submitted: r.data.submitted });
        watch();
      } else setError(r.error);
    });
  }

  const tx = (h: string) =>
    explorer ? (
      <a
        href={`${explorer}/tx/${h}`}
        target="_blank"
        rel="noreferrer"
        className="underline underline-offset-4"
      >
        {shortHash(h)}
      </a>
    ) : (
      shortHash(h)
    );

  return (
    <>
      <section className="fyn-card rounded-card p-6 sm:p-7">
        <span className="eyebrow">Early exit</span>
        <p className="mt-4 text-[14px] text-ink-muted">
          Unwind this lock before maturity at a signed mark-to-market price. The deposit pays the
          cost first; anything above it is paid from your wallet in USDC.
        </p>
        {price ? (
          <div className="mt-5">
            <dl className="border-t border-line text-[14px]">
              <Row
                label="Exit price (signed)"
                value={<Money value={usdc(price.cost)} display="code" />}
              />
              <Row
                label="Paid from the deposit"
                value={<Money value={usdc(price.fromDeposit)} display="code" />}
              />
              <Row
                label="Paid by you"
                value={<Money value={usdc(price.fromCustomer)} display="code" />}
              />
              <Row
                label="Deposit returned"
                value={<Money value={usdc(price.refund)} display="code" />}
              />
            </dl>
            <div className="mt-4">
              <Countdown seconds={left} total={quoteTtlSeconds} />
            </div>
            {!confirming ? (
              <div className="mt-5 flex flex-wrap gap-3">
                <Button
                  variant="secondary"
                  disabled={left <= 0 || pending}
                  onClick={() => setConfirming(true)}
                >
                  Exit at this price…
                </Button>
                <Button variant="ghost" disabled={pending} onClick={getPrice}>
                  Reprice
                </Button>
              </div>
            ) : (
              <div className="mt-5 rounded-control border border-negative/30 bg-negative/10 p-4">
                {moved ? (
                  <p className="mb-3 text-[14px] text-caution" role="status">
                    The exit price changed from{" "}
                    <Money value={usdc(moved.previous)} display="code" /> to{" "}
                    <Money value={usdc(moved.cost)} display="code" /> before your confirmation.
                    Nothing was cancelled. Confirm again only if the new price suits you.
                  </p>
                ) : null}
                <p className="text-[14px] text-ink">
                  Cancel this lock now for at most <Money value={usdc(price.cost)} display="code" />
                  ? The locked rate is given up and this cannot be undone.
                </p>
                <div className="mt-4 flex flex-wrap gap-3">
                  <Button variant="danger" disabled={left <= 0 || pending} onClick={cancel}>
                    {pending ? "Cancelling…" : "Confirm early exit"}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={pending}
                    onClick={() => {
                      setConfirming(false);
                      setMoved(null);
                    }}
                  >
                    Keep the lock
                  </Button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-5">
            <Button variant="secondary" disabled={pending} onClick={getPrice}>
              {pending ? "Pricing…" : "Get exit price"}
            </Button>
          </div>
        )}
      </section>

      <section className="fyn-card rounded-card p-6 sm:p-7">
        <span className="eyebrow">Sandbox tools</span>
        <p className="mt-4 text-[14px] text-ink-muted">
          {matured
            ? `The lock has matured. Settling delivers the ${deliver} from your sandbox wallet, pays out the locked amount and returns the deposit.`
            : "Skip ahead: move this lock's maturity to now (sandbox contracts only), then settle it."}
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          {matured ? (
            <Button disabled={pending} onClick={settle}>
              {pending ? "Settling…" : "Settle now"}
            </Button>
          ) : (
            <Button variant="secondary" disabled={pending} onClick={advance}>
              {pending ? "Moving…" : "Advance to maturity"}
            </Button>
          )}
        </div>
      </section>

      {error ? <ErrorNote error={error} /> : null}
      {done ? (
        <div className="rounded-control border border-positive/30 bg-positive/10 px-4 py-3 text-[14px]">
          <p className="text-ink">{done.what}.</p>
          {done.price ? (
            <p className="mt-1 text-ink-muted">
              Executed at <Money value={usdc(done.price.cost)} display="code" />:{" "}
              <Money value={usdc(done.price.fromDeposit)} display="code" /> from the deposit,{" "}
              <Money value={usdc(done.price.fromCustomer)} display="code" /> from you.
            </p>
          ) : null}
          {done.submitted.length ? (
            <p className="font-mono-ui mt-2 text-[12px] text-ink-muted">
              {done.submitted.map((h, i) => (
                <span key={h}>
                  {i ? " · " : ""}
                  {tx(h)}
                </span>
              ))}
            </p>
          ) : null}
          <p className="mt-1 text-[12px] text-ink-dim">
            The status updates once the chain confirms.
          </p>
        </div>
      ) : null}
    </>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-3 last:border-0">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="text-right text-ink">{value}</dd>
    </div>
  );
}

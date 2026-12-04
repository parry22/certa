"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { Button, Input, Money } from "@certa/ui";
import { advanceLock, drawDown } from "../../../actions";
import { ErrorNote } from "../../../../components/error-note";
import { LocalTime } from "../../../../components/local-time";
import { deliverMoney, receiveMoney, shortHash, usdc } from "../../../../lib/format";
import { isUnknownOutcomeCode } from "../../../../lib/schedule";
import type { DrawdownView, Side, UserError } from "../../../../lib/types";
import { checkDrawdown, drawnPercent, usdcInput, windowPhase } from "../../../../lib/window";

export interface WindowInfo {
  windowStart: string;
  drawdowns: number;
  drawnUsdc: string;
  remaining: {
    usdcNotional: string;
    deliverAmount: string;
    receiveAmount: string;
    deposit: string;
  };
}

export interface DrawdownRow {
  id: string;
  seq: number;
  usdcAmount: string;
  deliverAmount: string;
  receiveAmount: string;
  depositReleased: string;
  txHash: string;
  at: string;
}

const newKey = (what: string, lockId: string) => `runway-${what}-${lockId}-${crypto.randomUUID()}`;

/**
 * A window lock: where its window stands, what has been drawn and what is left, the drawdowns
 * the chain has confirmed, and a form to draw down more (sent from the sandbox wallet). Sandbox
 * time travel moves the window to now or puts now halfway through it.
 */
export function WindowPanel({
  lockId,
  side,
  active,
  maturity,
  window: w,
  rows,
  explorer,
}: {
  lockId: string;
  side: Side;
  active: boolean;
  maturity: string;
  window: WindowInfo;
  rows: DrawdownRow[];
  explorer: string | null;
}) {
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<UserError | null>(null);
  const [done, setDone] = useState<{ what: string; d?: DrawdownView; submitted: string[] } | null>(
    null,
  );
  const [pending, start] = useTransition();
  // One key per drawdown attempt; kept when the outcome is unknown so a retry replays it.
  const [key, setKey] = useState(() => newKey("drawdown", lockId));
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  // Refresh for a while after a transaction, until the indexer has caught up.
  const [watchUntil, setWatchUntil] = useState(0);
  useEffect(() => {
    if (!watchUntil) return;
    const t = setInterval(() => {
      if (Date.now() > watchUntil) setWatchUntil(0);
      else router.refresh();
    }, 3000);
    return () => clearInterval(t);
  }, [watchUntil, router]);
  const watch = () => setWatchUntil(Date.now() + 45_000);

  const phase = now === null ? null : windowPhase(w.windowStart, maturity, now);
  const check = amount.trim() ? checkDrawdown(amount, w.remaining.usdcNotional) : null;
  const pct = drawnPercent(w.drawnUsdc, w.remaining.usdcNotional);

  function draw() {
    if (!check?.ok) return;
    setError(null);
    const k = key;
    start(async () => {
      const r = await drawDown({ lockId, idempotencyKey: k, amount });
      if (r.ok) {
        setDone({ what: "Drawdown sent", d: r.data, submitted: r.data.submitted });
        setAmount("");
        setKey(newKey("drawdown", lockId));
        watch();
      } else {
        setError(r.error);
        if (!isUnknownOutcomeCode(r.error.code)) setKey(newKey("drawdown", lockId));
      }
    });
  }

  function travel(to: "window_start" | "mid_window") {
    setError(null);
    start(async () => {
      const r = await advanceLock({ lockId, idempotencyKey: newKey("advance", lockId), to });
      if (r.ok) {
        setDone({
          what: to === "window_start" ? "The window opens now" : "Now halfway through the window",
          submitted: r.data.submitted,
        });
        router.refresh();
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
    <section className="fyn-card rounded-card p-6 sm:p-7" aria-labelledby="window-heading">
      <span id="window-heading" className="eyebrow">
        Flexible window
      </span>
      <p className="mt-4 text-[14px] text-ink-muted">
        Use the locked rate in parts from <LocalTime iso={w.windowStart} /> until maturity. What is
        left settles at maturity, with what is left of the deposit.
      </p>

      <div className="mt-5" aria-hidden="true">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
          <div className="h-full rounded-full bg-white/70" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <dl className="mt-3 border-t border-line text-[14px]">
        <Row
          label={`Drawn (${w.drawdowns} ${w.drawdowns === 1 ? "drawdown" : "drawdowns"})`}
          value={<Money value={usdc(w.drawnUsdc)} display="code" />}
        />
        <Row
          label="Left to settle"
          value={<Money value={usdc(w.remaining.usdcNotional)} display="code" />}
        />
        <Row
          label="You still receive"
          value={<Money value={receiveMoney(side, w.remaining.receiveAmount)} display="code" />}
        />
        <Row
          label="Deposit still held"
          value={<Money value={usdc(w.remaining.deposit)} display="code" />}
        />
      </dl>

      {active && phase === "open" && BigInt(w.remaining.usdcNotional) > 0n ? (
        <form
          className="mt-5 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            draw();
          }}
        >
          <Input
            label="Draw down now"
            name="drawdown"
            inputMode="decimal"
            autoComplete="off"
            suffix="USDC"
            placeholder="2,500"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setError(null);
            }}
            error={check && !check.ok ? check.message : undefined}
            hint="Of the USDC leg, at the locked rate. Sent from your sandbox wallet; that share of the deposit comes back."
          />
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={pending || !check?.ok}>
              {pending ? "Drawing down…" : "Draw down"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => setAmount(usdcInput(w.remaining.usdcNotional))}
            >
              Everything left
            </Button>
          </div>
        </form>
      ) : active && phase === "before" ? (
        <div className="mt-5 flex flex-col gap-3">
          <p className="text-[14px] text-ink-muted">
            The window is not open yet. In the sandbox you can move it to now.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button variant="secondary" disabled={pending} onClick={() => travel("window_start")}>
              {pending ? "Moving…" : "Open the window now"}
            </Button>
            <Button variant="ghost" disabled={pending} onClick={() => travel("mid_window")}>
              Halfway through the window
            </Button>
          </div>
        </div>
      ) : active && phase === "closed" ? (
        <p className="mt-5 text-[14px] text-ink-muted">
          The window closed at maturity: settle what is left below.
        </p>
      ) : null}

      {rows.length ? (
        <div className="mt-6">
          <span className="eyebrow">Drawdowns</span>
          <ul className="mt-3 divide-y divide-line border-y border-line text-[13px]">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2.5">
                <span className="text-ink-muted">
                  #{r.seq} · <LocalTime iso={r.at} />
                </span>
                <span className="text-ink">
                  <Money value={deliverMoney(side, r.deliverAmount)} display="code" /> for{" "}
                  <Money value={receiveMoney(side, r.receiveAmount)} display="code" />
                </span>
                <span className="font-mono-ui w-full text-[12px] text-ink-dim">
                  Deposit back <Money value={usdc(r.depositReleased)} display="code" /> ·{" "}
                  {tx(r.txHash)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {error ? <ErrorNote className="mt-4" error={error} /> : null}
      {done ? (
        <div className="mt-4 rounded-control border border-positive/30 bg-positive/10 px-4 py-3 text-[14px]">
          <p className="text-ink">{done.what}.</p>
          {done.d ? (
            <p className="mt-1 text-ink-muted">
              <Money value={deliverMoney(side, done.d.deliverAmount)} display="code" /> for{" "}
              <Money value={receiveMoney(side, done.d.receiveAmount)} display="code" />;{" "}
              <Money value={usdc(done.d.depositReleased)} display="code" /> of the deposit back.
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
            The amounts update once the chain confirms.
          </p>
        </div>
      ) : null}
    </section>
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

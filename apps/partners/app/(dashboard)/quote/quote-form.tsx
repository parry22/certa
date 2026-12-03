"use client";

import { useActionState, useEffect, useState } from "react";
import { applyBps, fromMinorString, money } from "@certa/money";
import { Badge, Input, LockSummary, Money } from "@certa/ui";
import { ErrorNote } from "../../../components/error-note";
import { SubmitButton } from "../../../components/submit-button";
import {
  bpsLabel,
  formatTenor,
  formatUtc,
  legs,
  MARKUP_MAX_BPS,
  parseUsdcNotional,
  rateLabel,
} from "../../../lib/format";
import { parseReference } from "../../../lib/validate";
import {
  activateMarkup,
  lockQuote,
  requestQuote,
  type ActivateState,
  type LockState,
  type QuoteState,
} from "./actions";

export interface CustomerOption {
  id: string;
  name: string;
  kybStatus: "not_started" | "pending" | "approved" | "rejected";
  /** The sandbox wallet Certa holds for the customer, which managed locks sign with. */
  managedWallet: string | null;
}

const KYB_LABEL: Record<CustomerOption["kybStatus"], string> = {
  not_started: "KYB not started",
  pending: "KYB in review",
  approved: "approved",
  rejected: "KYB rejected",
};

const NO_QUOTE: QuoteState = {
  error: null,
  quote: null,
  markupBps: 0,
  tenorSeconds: 0,
  lockKey: null,
};

const selectCls =
  "h-11 w-full rounded-lg border border-white/[0.12] bg-paper px-3 text-[14px] text-ink outline-none focus:border-white/40";

/** Seconds until `iso`, ticking every second; 0 once past. */
function useSecondsLeft(iso: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!iso) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [iso]);
  if (!iso) return 0;
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 1000));
}

/** Lock one quote. Keyed by quote, so an error from an earlier quote does not linger. */
function LockForm({
  quoteId,
  lockKey,
  expired,
}: {
  quoteId: string;
  lockKey: string;
  expired: boolean;
}) {
  const [state, action] = useActionState<LockState, FormData>(lockQuote, { error: null });
  const [reference, setReference] = useState("");
  const checked = parseReference(reference);
  const serverRefError = state.error?.field === "reference" ? state.error.message : undefined;
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="quoteId" value={quoteId} />
      <input type="hidden" name="lockKey" value={lockKey} />
      <Input
        label="Reference (optional)"
        name="reference"
        autoComplete="off"
        placeholder="Payroll Jan 2027"
        value={reference}
        onChange={(e) => setReference(e.target.value)}
        error={checked.ok ? serverRefError : checked.error}
        hint="Your own label for the lock, up to 100 characters. Stored by Certa only, never on-chain; filter locks by it."
      />
      {state.error && state.error.field !== "reference" ? <ErrorNote error={state.error} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton disabled={expired || !checked.ok} pending="Locking…">
          Lock this rate
        </SubmitButton>
        <span className="text-[13px] text-ink-muted">
          {expired
            ? "This quote has expired. Quote again for a fresh rate."
            : "Sandbox: signed for the customer with their sandbox wallet (execution: managed)."}
        </span>
      </div>
    </form>
  );
}

/**
 * Shown when a quote with a markup is refused with PARTNER_NOT_ACTIVE. A local sandbox run can
 * activate the payout address itself; the hosted sandbox cannot yet.
 */
function ActivateMarkup() {
  const [state, action] = useActionState<ActivateState, FormData>(activateMarkup, {
    error: null,
    payout: null,
  });
  return (
    <div className="fyn-card flex flex-col gap-3 rounded-card p-5 text-[14px] leading-relaxed">
      <p className="text-ink">
        A markup above 0 bps is paid to your payout address, which has to be activated on-chain
        (FeeRouter) first.
      </p>
      <p className="text-ink-muted">
        If the API runs on your machine as a local sandbox (CERTA_DEPLOYMENT=sandbox), you can
        activate it here; markups then pay test USDC with no value. The hosted sandbox cannot
        activate it yet: ask Certa to, or quote with a 0 bps markup for now.
      </p>
      {state.payout ? (
        <p className="text-positive" role="status">
          Markup activated. Payouts go to{" "}
          <code className="font-mono-ui text-[12.5px] break-all">{state.payout}</code>. Get a quote
          again.
        </p>
      ) : (
        <form action={action}>
          <SubmitButton variant="secondary" pending="Activating…">
            Activate markup (local sandbox)
          </SubmitButton>
        </form>
      )}
      {state.error ? (
        <>
          <ErrorNote error={state.error} />
          {state.error.code === "NOT_AVAILABLE_IN_MODE" ? (
            <p className="text-ink-muted">
              This API is not a local sandbox run, so it cannot activate markups. Ask Certa to
              activate your payout address, or quote with a 0 bps markup.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function QuoteForm({
  customers,
  preselect,
  name,
  maxPerLockMinor,
}: {
  customers: CustomerOption[];
  preselect: string;
  name: string;
  maxPerLockMinor: string;
}) {
  const [state, action] = useActionState(requestQuote, NO_QUOTE);
  const [customerId, setCustomerId] = useState(preselect);
  const [amount, setAmount] = useState("10000");
  const [markup, setMarkup] = useState(25);
  const left = useSecondsLeft(state.quote?.expiresAt ?? null);

  const err = (f: string) => (state.error?.field === f ? state.error.message : undefined);
  const selected = customers.find((c) => c.id === customerId);
  const parsed = parseUsdcNotional(amount, BigInt(maxPerLockMinor));
  const markupPreview =
    parsed.ok && markup > 0 ? applyBps(money(parsed.minor, "USDC"), BigInt(markup), "ceil") : null;
  const q = state.quote;

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <form
        action={action}
        className="fyn-card flex min-w-0 flex-col gap-5 rounded-card p-5 sm:p-6 lg:col-span-6"
      >
        <div className="flex flex-col gap-1.5">
          <label htmlFor="customerId" className="eyebrow">
            Customer
          </label>
          <select
            id="customerId"
            name="customerId"
            className={selectCls}
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
          >
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {KYB_LABEL[c.kybStatus]}
              </option>
            ))}
          </select>
          {selected && selected.kybStatus !== "approved" ? (
            <p className="text-sm text-caution">
              This customer&apos;s checks are not approved yet, so the API will refuse to quote.
            </p>
          ) : null}
          {selected && !selected.managedWallet ? (
            <p className="text-sm text-ink-muted">
              This customer has no sandbox wallet, so a managed lock will be refused. Add a customer
              with a sandbox wallet to lock from here.
            </p>
          ) : null}
        </div>

        <input type="hidden" name="wallet" value={selected?.managedWallet ?? ""} />
        <div className="flex flex-col gap-1.5">
          <label htmlFor="side" className="eyebrow">
            Direction
          </label>
          <select id="side" name="side" className={selectCls} defaultValue="sell_base">
            <option value="sell_base">Customer delivers USDC, receives EURC</option>
            <option value="buy_base">Customer delivers EURC, receives USDC</option>
          </select>
        </div>

        <Input
          label="Amount (USDC leg)"
          name="amount"
          inputMode="decimal"
          autoComplete="off"
          suffix="USDC"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          error={err("amount")}
          hint="The USDC side of the lock, up to 6 decimals."
        />

        <div className="flex flex-col gap-1.5">
          <span id="tenor-label" className="eyebrow">
            Tenor
          </span>
          <div className="flex gap-3" role="group" aria-labelledby="tenor-label">
            <input
              name="tenorCount"
              inputMode="numeric"
              defaultValue="30"
              aria-label="Tenor length"
              aria-invalid={err("tenor") ? true : undefined}
              className={`${selectCls} tabular min-w-0 flex-1`}
            />
            <select
              name="tenorUnit"
              defaultValue="days"
              aria-label="Tenor unit"
              className={`${selectCls} w-32`}
            >
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </div>
          {err("tenor") ? <p className="text-sm text-negative">{err("tenor")}</p> : null}
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="markup-range" className="eyebrow">
              Your markup
            </label>
            <span className="tabular text-[14px] text-ink">
              {markup} bps · {bpsLabel(markup)}
            </span>
          </div>
          <input
            id="markup-range"
            type="range"
            min={0}
            max={MARKUP_MAX_BPS}
            step={1}
            value={markup}
            onChange={(e) => setMarkup(Number(e.target.value))}
            className="w-full accent-white"
            aria-valuetext={`${markup} basis points, ${bpsLabel(markup)}`}
          />
          <div className="flex items-center gap-3">
            <input
              name="markupBps"
              inputMode="numeric"
              value={String(markup)}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, "");
                setMarkup(Math.min(MARKUP_MAX_BPS, v === "" ? 0 : Number(v)));
              }}
              aria-label="Markup in basis points"
              className={`${selectCls} tabular w-28`}
            />
            <span className="text-[13px] text-ink-muted">
              bps (0–{MARKUP_MAX_BPS})
              {markupPreview ? (
                <>
                  {" "}
                  ≈ <Money value={markupPreview} display="code" /> to you
                </>
              ) : null}
            </span>
          </div>
          {err("markupBps") ? <p className="text-sm text-negative">{err("markupBps")}</p> : null}
        </div>

        {state.error && !["amount", "tenor", "markupBps"].includes(state.error.field ?? "") ? (
          <ErrorNote error={state.error} />
        ) : null}
        <div>
          <SubmitButton pending="Quoting…">{q ? "Quote again" : "Get a quote"}</SubmitButton>
        </div>
      </form>

      <div className="flex min-w-0 flex-col gap-4 lg:col-span-6">
        {/* Outside the quote form: forms cannot nest. */}
        {state.error?.code === "PARTNER_NOT_ACTIVE" ? <ActivateMarkup /> : null}
        {q ? (
          <>
            <LockSummary
              eyebrow={`Quote · ${formatTenor(state.tenorSeconds)}`}
              status={
                left > 0 ? (
                  <Badge tone="accent">Firm for {left} s</Badge>
                ) : (
                  <Badge tone="caution">Expired</Badge>
                )
              }
              headline="Customer receives, guaranteed"
              amount={<Money value={fromMinorString(q.receiveAmount, legs(q.side).receive)} />}
              rate={rateLabel(q.rate)}
              fee={<Money value={fromMinorString(q.fee, "USDC")} display="code" />}
              deposit={<Money value={fromMinorString(q.deposit, "USDC")} display="code" />}
              settles={formatUtc(q.maturity)}
              counterparty={`${name} (sandbox, Arc testnet)`}
              extra={[
                {
                  label: "Customer delivers",
                  value: (
                    <Money
                      value={fromMinorString(q.deliverAmount, legs(q.side).deliver)}
                      display="code"
                    />
                  ),
                },
                {
                  label: `Your markup (${state.markupBps} bps)`,
                  value: <Money value={fromMinorString(q.partnerMarkup, "USDC")} display="code" />,
                },
              ]}
              note={`Quote ${q.id}. Fee, deposit and your markup are in USDC, paid from the customer's wallet when the lock is created.`}
            />
            <LockForm
              key={q.id}
              quoteId={q.id}
              lockKey={state.lockKey ?? ""}
              expired={left === 0}
            />
          </>
        ) : (
          <div className="fyn-card rounded-card p-6 text-[14px] leading-relaxed text-ink-muted">
            The quote appears here with the rate, fee, deposit, settlement date, counterparty and
            your markup, side by side. It stays firm for 30 seconds; lock it before it expires.
          </div>
        )}
      </div>
    </div>
  );
}

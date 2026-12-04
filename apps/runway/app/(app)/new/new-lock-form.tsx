"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, Input, Money } from "@certa/ui";
import { lockQuote, requestQuote } from "../../actions";
import { Countdown } from "../../../components/countdown";
import { ErrorNote } from "../../../components/error-note";
import { Terms } from "../../../components/quote-terms";
import { skewOf, useCountdown } from "../../../components/use-countdown";
import { useIsClient } from "../../../components/use-is-client";
import { upfrontMinor, usdc } from "../../../lib/format";
import { checkReference } from "../../../lib/reference";
import { describeTenor, type TenorPreset } from "../../../lib/tenor";
import { WINDOW_CHOICES, type WindowChoice } from "../../../lib/window";
import { LocalTime } from "../../../components/local-time";
import type { AppLimits, QuoteView, Side, UserError } from "../../../lib/types";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const pad = (n: number) => String(n).padStart(2, "0");

function choiceClass(on: boolean) {
  return `rounded-control border px-3.5 py-2.5 text-left text-[14px] transition-colors ${
    on
      ? "border-white/60 bg-white/[0.08] text-ink"
      : "border-white/[0.12] text-ink-muted hover:border-white/30 hover:text-ink"
  }`;
}

const fieldClass =
  "h-11 w-full rounded-lg border border-white/[0.12] bg-paper px-3 text-[14px] text-ink outline-none focus:border-white/40";

export function NewLockForm({
  limits,
  presets: basePresets,
  initial,
  balanceUsdc,
  name,
}: {
  limits: AppLimits;
  presets: TenorPreset[];
  initial: { amount: string; side: Side; tenorSeconds: number | null };
  balanceUsdc: string | null;
  /** The product name from config (`productName()`), read on the server. */
  name: string;
}) {
  const router = useRouter();
  const isClient = useIsClient();
  const linked = initial.tenorSeconds;
  const match = linked ? basePresets.find((p) => p.seconds === linked) : undefined;
  const presets =
    linked && !match
      ? [
          ...basePresets,
          { id: "link", label: `${describeTenor(linked)} (from link)`, seconds: linked },
        ]
      : basePresets;

  const [amount, setAmount] = useState(initial.amount);
  const [side, setSide] = useState<Side>(initial.side);
  const [mode, setMode] = useState<"preset" | "exact">("preset");
  const [presetId, setPresetId] = useState(match?.id ?? (linked ? "link" : "30d"));
  const [date, setDate] = useState("");
  const [hour, setHour] = useState(9);
  const [label, setLabel] = useState("");
  const [windowChoice, setWindowChoice] = useState<WindowChoice>("none");
  const labelCheck = checkReference(label);

  const [quote, setQuote] = useState<QuoteView | null>(null);
  const [skew, setSkew] = useState(0);
  const [error, setError] = useState<UserError | null>(null);
  const [quoting, startQuote] = useTransition();
  const [locking, startLock] = useTransition();
  const left = useCountdown(quote?.expiresAt ?? null, skew);

  const maxUsdc = BigInt(limits.maxPerLockUsdcMinor) / 1_000_000n;
  const preset = presets.find((p) => p.id === presetId);

  function changed() {
    setQuote(null);
    setError(null);
  }

  function getQuote() {
    setError(null);
    let tenor: { tenorSeconds: number } | { maturity: string };
    if (mode === "preset") {
      if (!preset) return;
      tenor = { tenorSeconds: preset.seconds };
    } else {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
      if (!m) {
        setError({
          code: "INVALID_REQUEST",
          title: "Pick a date",
          message: "Choose the maturity date and hour.",
        });
        return;
      }
      const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour);
      tenor = { maturity: at.toISOString() };
    }
    startQuote(async () => {
      const r = await requestQuote({ side, amount, ...tenor, window: windowChoice });
      if (r.ok) {
        setSkew(skewOf(r.data.serverNow));
        setQuote(r.data);
      } else {
        setQuote(null);
        setError(r.error);
      }
    });
  }

  function lock() {
    if (!quote || !labelCheck.ok) return;
    const q = quote;
    const reference = labelCheck.reference;
    startLock(async () => {
      // One key per quote: a retried click replays the first answer and never locks twice.
      const r = await lockQuote({
        quoteId: q.id,
        idempotencyKey: `runway-lock-${q.id}`,
        ...(reference !== undefined ? { reference } : {}),
      });
      if (r.ok) router.push(`/locks/${r.data.id}`);
      else setError(r.error);
    });
  }

  const upfront = quote ? upfrontMinor(quote) : null;
  const short = upfront !== null && balanceUsdc !== null && BigInt(balanceUsdc) < upfront;

  return (
    <div className="mt-10 grid gap-6 lg:grid-cols-12">
      <form
        className="fyn-card flex min-w-0 flex-col gap-7 rounded-card p-6 sm:p-8 lg:col-span-7"
        onSubmit={(e) => {
          e.preventDefault();
          getQuote();
        }}
      >
        <Input
          label="Amount"
          name="amount"
          inputMode="decimal"
          autoComplete="off"
          suffix="USDC"
          placeholder="25,000"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            changed();
          }}
          hint={`Up to ${maxUsdc.toLocaleString("en-US")} USDC per lock. For more, or many dates, use a schedule.`}
          required
        />

        <Input
          label="Label"
          name="reference"
          autoComplete="off"
          placeholder="Payroll Jan 2027"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          error={labelCheck.ok ? undefined : labelCheck.message}
          hint={`Optional. Your own name for this lock, shown on the exposure map. Stored by ${name} only, never on-chain.`}
        />

        <fieldset className="flex flex-col gap-2">
          <legend className="eyebrow mb-2">Direction</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(
              [
                ["sell_base", "Deliver USDC, receive EURC", "Pay euro costs from a USDC treasury"],
                ["buy_base", "Deliver EURC, receive USDC", "Convert euro income back to USDC"],
              ] as const
            ).map(([value, label, detail]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={side === value}
                className={choiceClass(side === value)}
                onClick={() => {
                  setSide(value);
                  changed();
                }}
              >
                <span className="block">{label}</span>
                <span className="mt-0.5 block text-[12px] text-ink-dim">{detail}</span>
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="eyebrow mb-2">Maturity</legend>
          <div className="flex gap-2" role="radiogroup" aria-label="How to pick the maturity">
            {(
              [
                ["preset", "Preset"],
                ["exact", "Exact date and hour"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={mode === value}
                className={`rounded-full border px-3.5 py-1.5 text-[13px] transition-colors ${
                  mode === value
                    ? "border-white/60 bg-white/[0.08] text-ink"
                    : "border-white/[0.12] text-ink-muted hover:text-ink"
                }`}
                onClick={() => {
                  setMode(value);
                  changed();
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {mode === "preset" ? (
            <>
              <div
                className="grid grid-cols-2 gap-2 sm:grid-cols-3"
                role="radiogroup"
                aria-label="Maturity"
              >
                {presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={presetId === p.id}
                    className={`${choiceClass(presetId === p.id)} ${p.id === "weekend" ? "col-span-2 sm:col-span-1" : ""}`}
                    onClick={() => {
                      setPresetId(p.id);
                      changed();
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              {preset?.detail ? <p className="text-[12px] text-ink-dim">{preset.detail}</p> : null}
            </>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="maturity-date" className="eyebrow">
                  Date
                </label>
                <input
                  id="maturity-date"
                  type="date"
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    changed();
                  }}
                  className={fieldClass}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="maturity-hour" className="eyebrow">
                  Hour
                </label>
                <select
                  id="maturity-hour"
                  value={hour}
                  onChange={(e) => {
                    setHour(Number(e.target.value));
                    changed();
                  }}
                  className={fieldClass}
                >
                  {HOURS.map((h) => (
                    <option key={h} value={h}>
                      {pad(h)}:00
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-[12px] text-ink-dim sm:col-span-2">
                In your time zone
                {isClient ? ` (${Intl.DateTimeFormat().resolvedOptions().timeZone})` : ""}. From{" "}
                {limits.minTenorSeconds / 3600} hour to {limits.maxTenorSeconds / 86_400} days
                ahead.
              </p>
            </div>
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="eyebrow mb-2">When you can use the rate</legend>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Window">
            {WINDOW_CHOICES.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={windowChoice === c.id}
                className={choiceClass(windowChoice === c.id)}
                onClick={() => {
                  setWindowChoice(c.id);
                  changed();
                }}
              >
                <span className="block">{c.label}</span>
                <span className="mt-0.5 block text-[12px] text-ink-dim">{c.detail}</span>
              </button>
            ))}
          </div>
          {windowChoice !== "none" ? (
            <p className="text-[12px] text-ink-dim">
              A window lock: draw down any part at the locked rate inside the window, as often as
              you like; the rest settles at maturity. Priced at the worse end of the window for you,
              so the rate can differ slightly from a lock at maturity only.
            </p>
          ) : null}
        </fieldset>

        {error ? <ErrorNote error={error} /> : null}

        <div>
          <Button type="submit" size="lg" disabled={quoting || locking || !amount.trim()}>
            {quoting ? "Getting a firm quote…" : quote ? "Get a new quote" : "Get quote"}
          </Button>
        </div>
      </form>

      <div className="flex min-w-0 flex-col gap-4 lg:col-span-5">
        {quote ? (
          <>
            <Terms
              t={quote}
              eyebrow={`Firm quote · ${left > 0 ? "valid" : "expired"}`}
              counterparty={quote.counterparty}
              note="The deposit and fee are paid in USDC from your sandbox wallet when the lock is created. The deposit comes back at settlement."
              extra={
                quote.windowStart
                  ? [
                      {
                        label: "Use the rate from",
                        value: <LocalTime iso={quote.windowStart} />,
                      },
                    ]
                  : []
              }
            />
            <div className="fyn-card rounded-card p-5">
              <Countdown seconds={left} total={limits.quoteTtlSeconds} />
              <dl className="mt-4 border-t border-line pt-3 text-[13px]">
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">Paid now from your wallet</dt>
                  <dd>
                    <Money value={usdc(upfrontMinor(quote))} display="code" />
                  </dd>
                </div>
                {balanceUsdc !== null ? (
                  <div className="mt-1.5 flex justify-between gap-4">
                    <dt className="text-ink-muted">Wallet holds</dt>
                    <dd>
                      <Money value={usdc(balanceUsdc)} display="code" />
                    </dd>
                  </div>
                ) : null}
              </dl>
              {short ? (
                <p className="mt-3 text-[13px] text-caution">
                  Your wallet holds less test USDC than this lock needs upfront.{" "}
                  <Link href="/account" className="underline underline-offset-4">
                    Use the faucet
                  </Link>{" "}
                  or lock a smaller amount.
                </p>
              ) : null}
              <div className="mt-5 flex flex-wrap gap-3">
                <Button size="lg" disabled={left <= 0 || locking || !labelCheck.ok} onClick={lock}>
                  {locking ? "Locking on-chain…" : "Lock this rate"}
                </Button>
                {left <= 0 ? (
                  <Button variant="secondary" size="lg" disabled={quoting} onClick={getQuote}>
                    Requote
                  </Button>
                ) : null}
              </div>
            </div>
          </>
        ) : (
          <div className="fyn-card rounded-card p-6 text-[14px] text-ink-muted">
            <span className="eyebrow">Quote</span>
            <p className="mt-4">
              Get a firm quote to see the rate with its fee, deposit, settlement date and
              counterparty. You then have 30 seconds to lock it.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

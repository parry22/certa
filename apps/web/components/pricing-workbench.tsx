"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { applyBps, formatMoney, formatRate, fromMinorString, type Rate } from "@certa/money";
import {
  bpsPercent,
  indicativeMoney,
  maturityDate,
  maturityDateTime,
  parseUsdc,
} from "../lib/indicative";
import { demoHref, LINKS } from "../lib/links";
import { useIndicative, type CalculatorTerms } from "../lib/use-indicative";

const TENOR_PRESETS = [
  { label: "48h", days: 2 },
  { label: "7d", days: 7 },
  { label: "30d", days: 30 },
  { label: "90d", days: 90 },
  { label: "180d", days: 180 },
  { label: "365d", days: 365 },
] as const;

export function PricingWorkbench({
  rateScaled,
  rateDate,
  terms,
  nowMs,
}: {
  rateScaled: string;
  rateDate: string;
  terms: CalculatorTerms;
  nowMs: number;
}) {
  const rate: Rate = useMemo(
    () => ({ scaled: BigInt(rateScaled), base: "USDC", quote: "EURC" }),
    [rateScaled],
  );
  const maxLimit = useMemo(
    () => fromMinorString(terms.maxPerLockUsdcMinor, "USDC"),
    [terms.maxPerLockUsdcMinor],
  );
  // Presets scale with the per-lock maximum from config: $5,000 … $100,000 at $100K.
  const presets = useMemo(
    () => [20n, 10n, 2n, 1n].map((d) => (maxLimit.minor / d / 1_000_000n).toString()),
    [maxLimit],
  );
  const [amountInput, setAmountInput] = useState("25000");
  const [days, setDays] = useState(30);
  const [markupBps, setMarkupBps] = useState(0);

  const amount = useMemo(() => parseUsdc(amountInput), [amountInput]);
  const overLimit = amount !== null && amount.minor > maxLimit.minor;
  const tenorSeconds = days * 86400;
  const quote = useIndicative({
    amount,
    tenorSeconds,
    fallbackRate: rate,
    terms,
    nowMs,
    disabled: overLimit,
  });
  const figures = quote ? indicativeMoney(quote) : null;
  const payout = figures?.receive ?? null;
  const deposit = figures?.deposit ?? null;
  const baseFee = figures?.fee ?? null;
  const partnerMarkup =
    amount && !overLimit && markupBps > 0 ? applyBps(amount, BigInt(markupBps), "ceil") : null;
  const maxLabel = formatMoney(maxLimit, { display: "code" }).replace(".00 ", " ");
  const maxWhole = maxLabel.replace(" USDC", "");

  const maturityLabel = quote
    ? days <= 2
      ? maturityDateTime(quote.maturity)
      : maturityDate(quote.maturity)
    : maturityDate(new Date(nowMs + tenorSeconds * 1000).toISOString());

  return (
    <div className="grid gap-8 lg:grid-cols-12">
      <div className="fyn-card rounded-2xl p-7 sm:p-9 lg:col-span-6">
        <div className="space-y-7">
          <div>
            <label
              htmlFor="pricer-amount"
              className="font-mono-ui block text-[11px] tracking-[0.14em] text-[#808080] uppercase"
            >
              Notional Amount (USDC)
            </label>
            <input
              id="pricer-amount"
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              className="mt-2 h-12 w-full rounded-xl border border-white/[0.12] bg-[#0a0a0a] px-4 text-xl font-medium text-white outline-none focus:border-white/40"
            />
            <div className="mt-2.5 flex flex-wrap gap-2">
              {presets.map((val) => (
                <button
                  key={val}
                  type="button"
                  aria-pressed={amountInput === val}
                  onClick={() => setAmountInput(val)}
                  className={`rounded-full px-3 py-1 font-mono-ui text-xs transition ${
                    amountInput === val
                      ? "bg-white text-[#0a0a0a]"
                      : "border border-white/[0.1] bg-[#1b1b1b] text-[#8c8c8c] hover:text-white"
                  }`}
                >
                  ${BigInt(val).toLocaleString("en-US")}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor="pricer-days"
                className="font-mono-ui text-[11px] tracking-[0.14em] text-[#808080] uppercase"
              >
                Tenor ({days} days)
              </label>
              <span className="font-mono-ui text-xs text-[#8c8c8c]">Matures {maturityLabel}</span>
            </div>
            <input
              id="pricer-days"
              type="range"
              min={1}
              max={365}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="mt-3 w-full accent-white"
            />
            <div className="mt-2.5 flex flex-wrap gap-2">
              {TENOR_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  aria-pressed={days === p.days}
                  onClick={() => setDays(p.days)}
                  className={`rounded-full px-3 py-1 font-mono-ui text-xs transition ${
                    days === p.days
                      ? "bg-white text-[#0a0a0a]"
                      : "border border-white/[0.1] bg-[#1b1b1b] text-[#8c8c8c] hover:text-white"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor="pricer-markup"
                className="font-mono-ui text-[11px] tracking-[0.14em] text-[#808080] uppercase"
              >
                Partner Markup ({(markupBps / 100).toFixed(2)}%)
              </label>
              <span className="font-mono-ui text-xs text-[#808080]">0% – 5% optional</span>
            </div>
            <input
              id="pricer-markup"
              type="range"
              min={0}
              max={500}
              step={25}
              value={markupBps}
              onChange={(e) => setMarkupBps(Number(e.target.value))}
              className="mt-3 w-full accent-white"
            />
          </div>
        </div>
      </div>

      <div className="fyn-card flex flex-col justify-between rounded-2xl p-7 sm:p-9 lg:col-span-6">
        {quote && payout && deposit && baseFee && amount ? (
          <>
            <div>
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <span className="text-sm font-medium text-white">Indicative Quote</span>
                <span className="font-mono-ui text-[11px] tracking-[0.12em] text-[#8c8c8c] uppercase">
                  {quote.source === "api" ? "SANDBOX /v1/rates" : `ECB REF · ${rateDate}`}
                </span>
              </div>

              <div className="mt-6">
                <p className="font-mono-ui text-[11px] tracking-[0.14em] text-[#808080] uppercase">
                  Guaranteed Payout
                </p>
                <p
                  key={`${amountInput}-${days}`}
                  className="fyn-swap mt-1.5 text-4xl font-normal tracking-tight text-white sm:text-5xl"
                >
                  {formatMoney(payout)}{" "}
                  <span className="text-lg font-normal text-[#8c8c8c]">EURC</span>
                </p>
                <p className="font-mono-ui mt-2 text-[11px] text-[#808080]" role="status">
                  Rate{" "}
                  {formatRate({ scaled: BigInt(quote.rateScaled), base: "USDC", quote: "EURC" }, 4)}{" "}
                  EURC per USDC · {quote.label}
                </p>
              </div>

              <dl className="mt-7 divide-y divide-white/[0.06] border-t border-white/[0.06] text-[14px]">
                <div className="flex justify-between gap-4 py-3">
                  <dt className="text-[#8c8c8c]">Maturity Date</dt>
                  <dd className="font-mono-ui text-right text-white">{maturityLabel}</dd>
                </div>
                <div className="flex justify-between gap-4 py-3">
                  <dt className="text-[#8c8c8c]">
                    Escrow Deposit ({bpsPercent(terms.depositBps)})
                  </dt>
                  <dd className="font-mono-ui text-white">
                    {formatMoney(deposit, { display: "code" })}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-3">
                  <dt className="text-[#8c8c8c]">Protocol Fee ({bpsPercent(terms.feeBps)})</dt>
                  <dd className="font-mono-ui text-white">
                    {formatMoney(baseFee, { display: "code" })}
                  </dd>
                </div>
                {partnerMarkup ? (
                  <div className="flex justify-between gap-4 py-3">
                    <dt className="text-[#8c8c8c]">Partner Markup Revenue</dt>
                    <dd className="font-mono-ui text-white">
                      {formatMoney(partnerMarkup, { display: "code" })}
                    </dd>
                  </div>
                ) : null}
                <div className="flex justify-between gap-4 py-3">
                  <dt className="text-[#8c8c8c]">Settlement Fee</dt>
                  <dd className="font-mono-ui text-white">0.00 USDC</dd>
                </div>
                <div className="flex justify-between gap-4 py-3">
                  <dt className="text-[#8c8c8c]">Counterparty</dt>
                  <dd className="font-mono-ui text-right text-white">{terms.counterparty}</dd>
                </div>
              </dl>
            </div>

            <div className="mt-8 flex flex-wrap gap-3">
              <a href={LINKS.runway} className="fyn-pill-light">
                <span>Open Runway App</span>
                <span className="fyn-chevron" aria-hidden="true">
                  ›
                </span>
              </a>
              <Link href={demoHref("runway")} className="fyn-pill-dark">
                <span>Request block quote</span>
                <span className="fyn-chevron" aria-hidden="true">
                  ›
                </span>
              </Link>
            </div>
          </>
        ) : (
          <div className="my-auto py-10">
            <h2 className="text-xl font-normal text-white">
              {overLimit ? "Institutional block size" : "Enter a valid USDC notional"}
            </h2>
            <p className="mt-2 text-[14px] text-[#8c8c8c]">
              {overLimit
                ? `Self-serve quotes support up to ${maxLabel} per lock. Book a demo for higher desk limits.`
                : `Enter a positive USDC amount up to ${maxWhole}.`}
            </p>
            {overLimit ? (
              <div className="mt-6">
                <Link href={demoHref("runway")} className="fyn-pill-dark">
                  <span>Request block quote</span>
                  <span className="fyn-chevron" aria-hidden="true">
                    ›
                  </span>
                </Link>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

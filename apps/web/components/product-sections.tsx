"use client";

import { useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { applyBps, formatMoney, formatRate, fromMinorString, type Rate } from "@certa/money";
import { Money } from "@certa/ui";
import { track } from "../lib/analytics";
import { CONTRACTS, LOCK_ONE as L, short, txUrl, utc } from "../lib/contracts";
import {
  bpsPercent,
  indicativeMoney,
  MAX_DAYS,
  maturityDate,
  maturityDateTime,
  MIN_DAYS,
  parseDays,
  parseUsdc,
  QUICK_DAYS,
  wholeUsdc,
} from "../lib/indicative";
import { RUNWAY_NEW_LOCK_URL, runwayNewLockHref } from "../lib/links";
import type { SwingData } from "../lib/swing-chart";
import { useIndicative, type CalculatorTerms } from "../lib/use-indicative";
import ribbedOne from "../public/images/hero-ribbed-metal.jpg";
import monolithImg from "../public/images/monolith-dark.jpg";
import { AmbientVideo } from "./ambient-video";
import { SwingChartFigure } from "./swing-chart";

/** Days ahead shown before the visitor changes anything (one of the quick picks). */
const DEFAULT_DAYS = 30;

/** Whole-thousand USDC label: "$10k", "$100k". */
function presetLabel(minor: string): string {
  return `$${(BigInt(minor) / 1_000_000_000n).toString()}k`;
}

export function ProductSections({
  rateScaled,
  annualSwing,
  terms,
  nowMs,
  swing,
}: {
  rateScaled: string;
  annualSwing: string;
  terms: CalculatorTerms;
  nowMs: number;
  swing: SwingData;
}) {
  const rate: Rate = useMemo(
    () => ({ scaled: BigInt(rateScaled), base: "USDC", quote: "EURC" }),
    [rateScaled],
  );
  const maxLock = useMemo(
    () => fromMinorString(terms.maxPerLockUsdcMinor, "USDC"),
    [terms.maxPerLockUsdcMinor],
  );
  // Presets scale with the per-lock maximum from config: $10k, $25k, $50k, $100k at $100K.
  const presets = useMemo(
    () => [10n, 4n, 2n, 1n].map((d) => (maxLock.minor / d).toString()),
    [maxLock],
  );
  const [notionalStr, setNotionalStrRaw] = useState("25000");
  const [daysStr, setDaysStrRaw] = useState(String(DEFAULT_DAYS));
  // `calculator_used` once per page view, on the visitor's first change (W10).
  const used = useRef(false);
  function markUsed() {
    if (used.current) return;
    used.current = true;
    track("calculator_used");
  }
  function setNotionalStr(v: string) {
    markUsed();
    setNotionalStrRaw(v);
  }
  function setDaysStr(v: string) {
    markUsed();
    setDaysStrRaw(v);
  }
  const days = parseDays(daysStr);
  const tenorSeconds = (days ?? DEFAULT_DAYS) * 86400;

  const parsedMoney = useMemo(() => parseUsdc(notionalStr), [notionalStr]);
  const overLimit = parsedMoney !== null && parsedMoney.minor > maxLock.minor;
  const quote = useIndicative({
    amount: days === null ? null : parsedMoney,
    tenorSeconds,
    fallbackRate: rate,
    terms,
    nowMs,
    disabled: overLimit,
  });
  const figures = quote ? indicativeMoney(quote) : null;
  const payout = figures?.receive ?? null;
  const protectedDelta = payout ? applyBps(payout, 500n, "floor") : null;
  const deposit = figures?.deposit ?? null;
  const fee = figures?.fee ?? null;
  const maxLabel = formatMoney(maxLock, { display: "code" }).replace(".00 ", " ");
  const lockHref =
    parsedMoney && !overLimit && days !== null
      ? runwayNewLockHref(wholeUsdc(parsedMoney), tenorSeconds)
      : RUNWAY_NEW_LOCK_URL;
  const maturityText = quote
    ? tenorSeconds < 2 * 86400
      ? maturityDateTime(quote.maturity)
      : maturityDate(quote.maturity)
    : null;

  return (
    <div className="bg-[#0a0a0a]">
      {/* 01 Weekend & Intraday */}
      <section className="border-t border-white/[0.08] py-24" aria-labelledby="sec-01-title">
        <div className="fyn-wrap">
          <div className="fyn-reveal grid gap-8 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <span className="font-mono-ui text-xs tracking-[0.14em] text-[#808080] uppercase">
                01 &nbsp; Weekend &amp; Intraday
              </span>
            </div>
            <div className="lg:col-span-8">
              <h2 id="sec-01-title" className="fyn-h2 text-white">
                Hold your rate
                <span className="block text-[#8c8c8c]">the moment USDC lands</span>
              </h2>
              <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-[#8c8c8c]">
                For liquidity providers, OTC desks, and payment ramps that settle local or euro
                payouts on Friday night and cannot rebalance until FX markets reopen Monday.
              </p>
            </div>
          </div>

          <div
            className="fyn-reveal relative mt-12 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#111111] p-6 sm:p-10"
            style={{ ["--stagger" as string]: 1 }}
          >
            <Image
              src={ribbedOne}
              alt=""
              fill
              className="object-cover opacity-45"
              sizes="(max-width: 1240px) 100vw, 1240px"
            />
            <div className="relative z-10 mx-auto max-w-2xl rounded-xl border border-white/[0.1] bg-[#131313]/95 p-6 transition-colors duration-200 hover:border-white/[0.18] sm:p-8">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <span className="text-sm font-medium text-white">Weekend Corridor</span>
                <span className="font-mono-ui inline-flex items-center gap-2 text-[11px] tracking-[0.12em] text-[#8c8c8c] uppercase">
                  <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
                    <span className="fyn-live-pulse absolute inline-flex h-full w-full rounded-full bg-white" />
                    <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-white/80" />
                  </span>
                  1 – 72 HOURS · ACTIVE
                </span>
              </div>

              <div className="mt-6 grid gap-4 sm:grid-cols-3">
                <div className="rounded-lg bg-[#0d0d0d] p-4 transition-colors duration-150 hover:bg-[#161616]">
                  <p className="font-mono-ui text-[10px] tracking-[0.12em] text-[#808080] uppercase">
                    Market Close
                  </p>
                  <p className="mt-1.5 text-base font-medium text-white">Fri 17:00 EST</p>
                </div>
                <div className="rounded-lg bg-[#1b1b1b] p-4 transition-colors duration-150 hover:bg-[#222222]">
                  <p className="font-mono-ui text-[10px] tracking-[0.12em] text-[#8c8c8c] uppercase">
                    Gap Covered
                  </p>
                  <p className="mt-1.5 text-base font-medium text-white">63h Rate Held</p>
                </div>
                <div className="rounded-lg bg-[#0d0d0d] p-4 transition-colors duration-150 hover:bg-[#161616]">
                  <p className="font-mono-ui text-[10px] tracking-[0.12em] text-[#808080] uppercase">
                    Rebalance
                  </p>
                  <p className="mt-1.5 text-base font-medium text-white">Mon 08:00 CET</p>
                </div>
              </div>
            </div>
          </div>

          <div className="fyn-reveal mt-10 grid gap-8 sm:grid-cols-3">
            <div>
              <h3 className="text-[15px] font-medium text-white">Friday-to-Monday locks</h3>
              <p className="mt-1.5 text-[14px] text-[#8c8c8c]">
                Keep quoting tight spreads while traditional banking corridors are offline.
              </p>
            </div>
            <div>
              <h3 className="text-[15px] font-medium text-white">Public holidays covered</h3>
              <p className="mt-1.5 text-[14px] text-[#8c8c8c]">
                On-chain execution and settlement run continuously every day of the year.
              </p>
            </div>
            <div>
              <h3 className="text-[15px] font-medium text-white">Priced before commit</h3>
              <p className="mt-1.5 text-[14px] text-[#8c8c8c]">
                Inspect exact payout, collateral, and fee inside the signed quote first.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 02 Treasury & Runway */}
      <section className="border-t border-white/[0.08] py-24" aria-labelledby="sec-02-title">
        <div className="fyn-wrap">
          <div className="fyn-reveal grid gap-8 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <span className="font-mono-ui text-xs tracking-[0.14em] text-[#808080] uppercase">
                02 &nbsp; Treasury &amp; Pricing
              </span>
            </div>
            <div className="lg:col-span-8">
              <h2 id="sec-02-title" className="fyn-h2 text-white">
                Fix future euro spend
                <span className="block text-[#8c8c8c]">on exact maturity dates</span>
              </h2>
              <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-[#8c8c8c]">
                Over the past year, a single $100,000 payment swung by {annualSwing} on spot
                markets. Price an indicative forward lock below for payroll, supplier bills, or
                receivables.
              </p>
            </div>
          </div>

          <div
            className="fyn-reveal relative mt-12 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#111111] p-6 sm:p-10"
            style={{ ["--stagger" as string]: 1 }}
          >
            <Image
              src={monolithImg}
              alt=""
              fill
              className="object-cover opacity-50"
              sizes="(max-width: 1240px) 100vw, 1240px"
            />
            <div className="relative z-10 mx-auto max-w-xl rounded-2xl border border-white/[0.1] bg-[#131313]/95 p-6 transition-colors duration-200 hover:border-white/[0.18] sm:p-8">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-medium text-white">Indicative Forward Quote</h3>
                  <p className="mt-0.5 text-[12px] text-[#808080]">
                    Locked exchange rate, zero settlement spread (partner markup may apply)
                  </p>
                </div>
                <span className="font-mono-ui rounded-full border border-white/[0.1] bg-[#0d0d0d] px-3 py-1 text-[10px] tracking-[0.12em] text-[#8c8c8c] uppercase">
                  0.00 Variance
                </span>
              </div>

              {/* Notional input + presets */}
              <div className="mt-5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="home-notional"
                    className="font-mono-ui text-[10px] tracking-[0.14em] text-[#808080] uppercase"
                  >
                    Amount to Hedge
                  </label>
                  <div className="flex gap-1.5">
                    {presets.map((minor) => {
                      const amt = (BigInt(minor) / 1_000_000n).toString();
                      return (
                        <button
                          key={minor}
                          type="button"
                          aria-pressed={notionalStr === amt}
                          onClick={() => setNotionalStr(amt)}
                          className={`rounded-md px-2 py-0.5 font-mono-ui text-[11px] transition-colors ${
                            notionalStr === amt
                              ? "bg-white/15 text-white"
                              : "text-[#808080] hover:text-white"
                          }`}
                        >
                          {presetLabel(minor)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="relative mt-2 flex items-center rounded-xl border border-white/[0.12] bg-[#0a0a0a] px-4 focus-within:border-white/40">
                  <input
                    id="home-notional"
                    type="text"
                    value={notionalStr}
                    onChange={(e) => setNotionalStr(e.target.value)}
                    className="h-12 w-full bg-transparent text-xl font-medium text-white outline-none"
                  />
                  <span className="font-mono-ui ml-2 shrink-0 text-xs tracking-[0.1em] text-[#808080]">
                    USDC
                  </span>
                </div>
              </div>

              {/* Days ahead: 1–365, with 7/30/60 as quick picks (W5) */}
              <div className="mt-5">
                <div className="flex items-center justify-between gap-3">
                  <label
                    htmlFor="home-days"
                    className="font-mono-ui text-[10px] tracking-[0.14em] text-[#808080] uppercase"
                  >
                    Days ahead
                  </label>
                  <div className="flex gap-1.5">
                    {QUICK_DAYS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={days === d}
                        onClick={() => setDaysStr(String(d))}
                        className={`rounded-md px-2 py-0.5 font-mono-ui text-[11px] transition-colors ${
                          days === d ? "bg-white/15 text-white" : "text-[#808080] hover:text-white"
                        }`}
                      >
                        {d} days
                      </button>
                    ))}
                  </div>
                </div>

                <div className="relative mt-2 flex items-center rounded-xl border border-white/[0.12] bg-[#0a0a0a] px-4 focus-within:border-white/40">
                  <input
                    id="home-days"
                    type="number"
                    inputMode="numeric"
                    min={MIN_DAYS}
                    max={MAX_DAYS}
                    step={1}
                    value={daysStr}
                    onChange={(e) => setDaysStr(e.target.value)}
                    aria-describedby="home-days-hint"
                    className="h-12 w-full bg-transparent text-xl font-medium text-white outline-none"
                  />
                  <span className="font-mono-ui ml-2 shrink-0 text-xs tracking-[0.1em] text-[#808080]">
                    DAYS
                  </span>
                </div>
                <input
                  type="range"
                  min={MIN_DAYS}
                  max={MAX_DAYS}
                  step={1}
                  value={days ?? DEFAULT_DAYS}
                  onChange={(e) => setDaysStr(e.target.value)}
                  aria-label="Days ahead"
                  aria-describedby="home-days-hint"
                  className="mt-3 w-full accent-white"
                />
                <p id="home-days-hint" className="mt-1 text-[11px] text-[#808080]">
                  From {MIN_DAYS} to {MAX_DAYS} days.
                </p>
              </div>

              {/* Indicative payout: calculator output, not a quote */}
              <div
                className="mt-5 rounded-xl border border-white/[0.08] bg-[#0d0d0d] p-5"
                role="status"
              >
                <span className="font-mono-ui text-[10px] tracking-[0.14em] text-[#808080] uppercase">
                  Indicative payout
                </span>
                <p
                  key={`${notionalStr}-${daysStr}`}
                  className="fyn-swap mt-1.5 text-2xl font-normal tracking-tight text-white sm:text-3xl"
                >
                  {quote && payout && maturityText ? (
                    <>
                      You&rsquo;d receive <Money value={payout} /> on {maturityText}{" "}
                      <span className="align-middle text-[12px] font-normal tracking-normal text-[#8c8c8c]">
                        · {quote.label}
                      </span>
                    </>
                  ) : (
                    "—"
                  )}
                </p>
                {protectedDelta ? (
                  <p className="mt-2 text-[12px] text-[#8c8c8c]">
                    Shields <span className="text-white">{formatMoney(protectedDelta)} EURC</span>{" "}
                    against a 5% adverse spot move.
                  </p>
                ) : null}
                {overLimit ? (
                  <p className="mt-2 text-[12px] text-[#8c8c8c]">
                    Self-serve quotes support up to {maxLabel} per lock. Book a demo for higher desk
                    limits.
                  </p>
                ) : days === null ? (
                  <p className="mt-2 text-[12px] text-[#8c8c8c]">
                    Enter whole days ahead, from {MIN_DAYS} to {MAX_DAYS}.
                  </p>
                ) : quote ? (
                  <p className="font-mono-ui mt-2 text-[11px] text-[#808080]">
                    Rate{" "}
                    {formatRate(
                      { scaled: BigInt(quote.rateScaled), base: "USDC", quote: "EURC" },
                      4,
                    )}{" "}
                    EURC per USDC
                  </p>
                ) : null}
              </div>

              {/* Terms beside the rate: deposit, fee, maturity date, counterparty */}
              <dl className="mt-4 grid grid-cols-2 gap-3 text-[13px]">
                <div className="rounded-lg bg-[#0d0d0d] px-4 py-3">
                  <dt className="text-[11px] text-[#808080]">
                    Segregated Escrow ({bpsPercent(terms.depositBps)})
                  </dt>
                  <dd className="font-mono-ui mt-1 text-white">
                    {deposit ? formatMoney(deposit, { display: "code" }) : "—"}
                  </dd>
                </div>
                <div className="rounded-lg bg-[#0d0d0d] px-4 py-3">
                  <dt className="text-[11px] text-[#808080]">
                    Upfront Fee ({bpsPercent(terms.feeBps)})
                  </dt>
                  <dd className="font-mono-ui mt-1 text-white">
                    {fee ? formatMoney(fee, { display: "code" }) : "—"}
                  </dd>
                </div>
                <div className="rounded-lg bg-[#0d0d0d] px-4 py-3">
                  <dt className="text-[11px] text-[#808080]">Maturity Date</dt>
                  <dd className="font-mono-ui mt-1 text-white">{maturityText ?? "—"}</dd>
                </div>
                <div className="rounded-lg bg-[#0d0d0d] px-4 py-3">
                  <dt className="text-[11px] text-[#808080]">Counterparty</dt>
                  <dd className="font-mono-ui mt-1 text-white">{terms.counterparty}</dd>
                </div>
              </dl>

              {parsedMoney && !overLimit ? (
                <SwingChartFigure amount={parsedMoney} data={swing} />
              ) : null}

              {/* Conversion CTAs */}
              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <a
                  href={lockHref}
                  onClick={() => track("cta_clicked", { cta: "calculator_lock" })}
                  className="fyn-pill-light h-11 w-full justify-center sm:w-auto sm:px-6"
                >
                  <span>Lock this rate</span>
                  <span className="fyn-chevron" aria-hidden="true">
                    ›
                  </span>
                </a>
                <Link
                  href="/pricing"
                  className="fyn-link-underline justify-center text-[13px] sm:justify-start"
                >
                  <span>Customize tenor &amp; markup</span>
                  <span className="fyn-arrow" aria-hidden="true">
                    ↗
                  </span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 03 Segregated Escrow & Verifiable Settlement */}
      <section className="border-t border-white/[0.08] py-24" aria-labelledby="sec-03-title">
        <div className="fyn-wrap">
          <div className="fyn-reveal grid gap-8 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <span className="font-mono-ui text-xs tracking-[0.14em] text-[#808080] uppercase">
                03 &nbsp; Escrow &amp; Settlement
              </span>
            </div>
            <div className="lg:col-span-8">
              <h2 id="sec-03-title" className="fyn-h2 text-white">
                Isolated per lock,
                <span className="block text-[#8c8c8c]">never on a balance sheet</span>
              </h2>
              <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-[#8c8c8c]">
                Customer deposits and matching liquidity reserves are locked per position inside
                smart contracts on Arc. Every quote, creation, and settlement carries a verifiable
                on-chain receipt.
              </p>
            </div>
          </div>

          <div
            className="fyn-reveal relative mt-12 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#111111] p-6 sm:p-10"
            style={{ ["--stagger" as string]: 1 }}
          >
            <AmbientVideo
              src="/video/ocean-night.webm"
              poster="/video/ocean-night-poster.jpg"
              className="absolute inset-0 h-full w-full object-cover opacity-35"
            />

            <div className="relative z-10 mx-auto max-w-2xl rounded-xl border border-white/[0.1] bg-[#131313]/95 p-6 transition-colors duration-200 hover:border-white/[0.18] sm:p-8">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <span className="text-sm font-medium text-white">Settlement · Lock #{L.id}</span>
                <span className="font-mono-ui text-[11px] tracking-[0.12em] text-white uppercase">
                  SETTLED · 0.00 VARIANCE
                </span>
              </div>

              <dl className="mt-4 divide-y divide-white/[0.06] text-[14px]">
                <div className="flex justify-between py-3">
                  <dt className="text-[#8c8c8c]">LockManager Contract</dt>
                  <dd className="font-mono-ui text-white">{short(CONTRACTS.LockManager)}</dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-[#8c8c8c]">Locked / Paid Amount</dt>
                  <dd className="font-mono-ui text-white">4.59 EURC / 4.59 EURC</dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-[#8c8c8c]">Maturity Timestamp</dt>
                  <dd className="font-mono-ui text-white">{utc(L.maturity)}</dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-[#8c8c8c]">Settlement Transaction</dt>
                  <dd>
                    <a
                      href={txUrl(L.settled.tx)}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono-ui inline-flex items-center gap-1 text-white underline decoration-white/30 underline-offset-4 transition-colors duration-150 hover:decoration-white"
                    >
                      <span>{short(L.settled.tx, 10, 6)}</span>
                      <span aria-hidden="true">↗</span>
                    </a>
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

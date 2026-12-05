"use client";

import { useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { applyBps, formatMoney, formatRate, fromMinorString, type Rate } from "@certa/money";
import { Money } from "@certa/ui";
import { track } from "../lib/analytics";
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

/** Escrow and settlement in three steps, icons over words. */
const SETTLE_STEPS = [
  {
    title: "Deposit locked",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" aria-hidden="true">
        <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" />
        <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" />
      </svg>
    ),
  },
  {
    title: "Held in escrow",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" aria-hidden="true">
        <path d="M12 3l7 3v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z" stroke="currentColor" />
      </svg>
    ),
  },
  {
    title: "Paid out exactly",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" aria-hidden="true">
        <path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    ),
  },
];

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
                For OTC desks, ramps and liquidity providers paying out when FX markets are closed.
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
            <div className="relative z-10 mx-auto max-w-2xl rounded-xl border border-white/[0.1] bg-[#131313]/95 p-6 sm:p-8">
              {/* Markets close Friday, reopen Monday: the lock bridges the gap. */}
              <div className="flex items-end justify-between text-[13px] text-[#8c8c8c]">
                <span>
                  Markets close
                  <span className="mt-1 block text-lg font-medium text-white">Fri 17:00</span>
                </span>
                <span className="text-right">
                  Markets reopen
                  <span className="mt-1 block text-lg font-medium text-white">Mon 08:00</span>
                </span>
              </div>
              <div className="relative mt-5 h-10" aria-hidden="true">
                <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/15" />
                <div className="absolute inset-x-0 top-1/2 flex -translate-y-1/2 items-center justify-center">
                  <span className="h-1.5 w-full rounded-full bg-gradient-to-r from-white/30 via-white to-white/30" />
                </div>
                <span className="absolute top-1/2 left-0 h-3 w-3 -translate-y-1/2 rounded-full border-2 border-white bg-[#131313]" />
                <span className="absolute top-1/2 right-0 h-3 w-3 -translate-y-1/2 rounded-full border-2 border-white bg-[#131313]" />
              </div>
              <p className="mt-4 text-center text-2xl font-normal tracking-tight text-white sm:text-3xl">
                63 hours, one rate
              </p>
            </div>
          </div>

          <ul className="fyn-reveal mt-10 flex flex-wrap gap-3 text-[14px] text-white/85">
            {["Weekends", "Public holidays", "Priced before you commit"].map((item) => (
              <li
                key={item}
                className="inline-flex items-center gap-2 rounded-full border border-white/[0.12] px-4 py-2"
              >
                <span className="text-[#8c8c8c]" aria-hidden="true">
                  ✓
                </span>
                {item}
              </li>
            ))}
          </ul>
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
                Over the past year, a $100,000 payment swung by {annualSwing}. Try a lock below.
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
                Every lock has its own escrow. Every step leaves an on-chain receipt.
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

            <ol className="relative z-10 mx-auto grid max-w-3xl gap-3 sm:grid-cols-3">
              {SETTLE_STEPS.map((step, i) => (
                <li
                  key={step.title}
                  className="flex flex-col items-center rounded-xl border border-white/[0.1] bg-[#131313]/95 px-5 py-7 text-center"
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/[0.16] text-white">
                    {step.icon}
                  </span>
                  <span className="font-mono-ui mt-4 text-[11px] tracking-[0.14em] text-[#808080]">
                    0{i + 1}
                  </span>
                  <span className="mt-1 text-[16px] font-medium text-white">{step.title}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>
    </div>
  );
}

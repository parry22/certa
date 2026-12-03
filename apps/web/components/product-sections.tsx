"use client";

import { useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { applyBps, convert, formatMoney, parseMoney, type Rate } from "@certa/money";
import { CONTRACTS, LOCK_ONE as L, short, txUrl, utc } from "../lib/contracts";
import ribbedOne from "../public/images/hero-ribbed-metal.jpg";
import monolithImg from "../public/images/monolith-dark.jpg";

const QUICK_TENORS = [
  { label: "48 Hours", seconds: 48 * 3600 },
  { label: "30 Days", seconds: 30 * 86400 },
  { label: "90 Days", seconds: 90 * 86400 },
] as const;

export function ProductSections({
  rateScaled,
  annualSwing,
}: {
  rateScaled: string;
  annualSwing: string;
}) {
  const rate: Rate = useMemo(
    () => ({ scaled: BigInt(rateScaled), base: "USDC", quote: "EURC" }),
    [rateScaled],
  );
  const [notionalStr, setNotionalStr] = useState("25000");
  const [tenorIdx, setTenorIdx] = useState(0);

  const parsedMoney = useMemo(() => {
    try {
      const m = parseMoney(notionalStr.replace(/,/g, "").trim() || "0", "USDC");
      return m.minor > 0n ? m : null;
    } catch {
      return null;
    }
  }, [notionalStr]);

  const payout = parsedMoney ? convert(parsedMoney, rate, "floor") : null;
  const protectedDelta = payout ? applyBps(payout, 500n, "floor") : null;
  const deposit = parsedMoney ? applyBps(parsedMoney, 500n, "ceil") : null;
  const fee = parsedMoney ? applyBps(parsedMoney, 30n, "ceil") : null;

  return (
    <div className="bg-[#0a0a0a]">
      {/* 01 Weekend & Intraday */}
      <section className="border-t border-white/[0.08] py-24" aria-labelledby="sec-01-title">
        <div className="fyn-wrap">
          <div className="fyn-reveal grid gap-8 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <span className="font-mono-ui text-xs tracking-[0.14em] text-[#737373] uppercase">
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
              alt="Dark brushed steel fluted architectural pattern"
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
                  <p className="font-mono-ui text-[10px] tracking-[0.12em] text-[#6e6e6e] uppercase">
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
                  <p className="font-mono-ui text-[10px] tracking-[0.12em] text-[#6e6e6e] uppercase">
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
              <span className="font-mono-ui text-xs tracking-[0.14em] text-[#737373] uppercase">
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
              alt="Monochrome architectural smoked glass monoliths"
              fill
              className="object-cover opacity-50"
              sizes="(max-width: 1240px) 100vw, 1240px"
            />
            <div className="relative z-10 mx-auto max-w-xl rounded-2xl border border-white/[0.1] bg-[#131313]/95 p-6 transition-colors duration-200 hover:border-white/[0.18] sm:p-8">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-medium text-white">Indicative Forward Quote</h3>
                  <p className="mt-0.5 text-[12px] text-[#737373]">
                    Locked exchange rate, zero settlement spread
                  </p>
                </div>
                <span className="font-mono-ui rounded-full border border-white/[0.1] bg-[#0d0d0d] px-3 py-1 text-[10px] tracking-[0.12em] text-[#8c8c8c] uppercase">
                  0.00 Variance
                </span>
              </div>

              {/* Tenor selector */}
              <div className="mt-5 grid grid-cols-3 gap-1.5 rounded-xl border border-white/[0.08] bg-[#0a0a0a] p-1">
                {QUICK_TENORS.map((t, i) => (
                  <button
                    key={t.label}
                    type="button"
                    onClick={() => setTenorIdx(i)}
                    className={`h-8 rounded-lg font-mono-ui text-[11px] transition-[background-color,color,transform] duration-150 active:scale-95 ${
                      tenorIdx === i
                        ? "bg-white font-medium text-[#0a0a0a]"
                        : "text-[#8c8c8c] hover:text-white"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {/* Notional input + presets */}
              <div className="mt-5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="home-notional"
                    className="font-mono-ui text-[10px] tracking-[0.14em] text-[#737373] uppercase"
                  >
                    Amount to Hedge
                  </label>
                  <div className="flex gap-1.5">
                    {["10000", "25000", "50000"].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setNotionalStr(amt)}
                        className={`rounded-md px-2 py-0.5 font-mono-ui text-[11px] transition-colors ${
                          notionalStr === amt
                            ? "bg-white/15 text-white"
                            : "text-[#6e6e6e] hover:text-white"
                        }`}
                      >
                        ${Number(amt) / 1000}k
                      </button>
                    ))}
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
                  <span className="font-mono-ui ml-2 shrink-0 text-xs tracking-[0.1em] text-[#737373]">
                    USDC
                  </span>
                </div>
              </div>

              {/* Guaranteed output highlight */}
              <div className="mt-5 rounded-xl border border-white/[0.08] bg-[#0d0d0d] p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono-ui text-[10px] tracking-[0.14em] text-[#737373] uppercase">
                    Guaranteed Payout
                  </span>
                  <span className="text-[12px] text-[#8c8c8c]">
                    {QUICK_TENORS[tenorIdx]!.label}
                  </span>
                </div>
                <p
                  key={`${notionalStr}-${tenorIdx}`}
                  className="fyn-swap mt-1.5 text-3xl font-normal tracking-tight text-white sm:text-4xl"
                >
                  {payout ? formatMoney(payout) : "—"}{" "}
                  <span className="text-base font-normal text-[#8c8c8c]">EURC</span>
                </p>
                {protectedDelta ? (
                  <p className="mt-2 text-[12px] text-[#8c8c8c]">
                    Shields <span className="text-white">{formatMoney(protectedDelta)} EURC</span>{" "}
                    against a 5% adverse spot move.
                  </p>
                ) : null}
              </div>

              {/* Clean 2-column terms */}
              <dl className="mt-4 grid grid-cols-2 gap-3 text-[13px]">
                <div className="rounded-lg bg-[#0d0d0d] px-4 py-3">
                  <dt className="text-[11px] text-[#737373]">Segregated Escrow (5%)</dt>
                  <dd className="font-mono-ui mt-1 text-white">
                    {deposit ? formatMoney(deposit, { display: "code" }) : "—"}
                  </dd>
                </div>
                <div className="rounded-lg bg-[#0d0d0d] px-4 py-3">
                  <dt className="text-[11px] text-[#737373]">Upfront Fee (0.30%)</dt>
                  <dd className="font-mono-ui mt-1 text-white">
                    {fee ? formatMoney(fee, { display: "code" }) : "—"}
                  </dd>
                </div>
              </dl>

              {/* Conversion CTAs */}
              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <Link
                  href="/demo"
                  className="fyn-pill-light h-11 w-full justify-center sm:w-auto sm:px-6"
                >
                  <span>Lock this rate</span>
                  <span className="fyn-chevron" aria-hidden="true">
                    ›
                  </span>
                </Link>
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
              <span className="font-mono-ui text-xs tracking-[0.14em] text-[#737373] uppercase">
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
            <video
              autoPlay
              muted
              loop
              playsInline
              preload="metadata"
              poster="/video/ocean-night-poster.jpg"
              className="absolute inset-0 h-full w-full object-cover opacity-35"
              aria-hidden="true"
            >
              <source src="/video/ocean-night.webm" type="video/webm" />
            </video>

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

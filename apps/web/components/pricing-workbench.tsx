"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { applyBps, convert, formatMoney, parseMoney, type Rate } from "@certa/money";
import { LINKS } from "../lib/links";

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
  now,
}: {
  rateScaled: string;
  rateDate: string;
  now: string;
}) {
  const rate: Rate = useMemo(
    () => ({ scaled: BigInt(rateScaled), base: "USDC", quote: "EURC" }),
    [rateScaled],
  );
  const [amountInput, setAmountInput] = useState("25000");
  const [days, setDays] = useState(30);
  const [markupBps, setMarkupBps] = useState(0);

  const amount = useMemo(() => {
    try {
      const m = parseMoney(amountInput.replace(/,/g, "").trim() || "0", "USDC");
      return m.minor > 0n ? m : null;
    } catch {
      return null;
    }
  }, [amountInput]);

  const maxLimit = parseMoney("50000", "USDC");
  const overLimit = amount !== null && amount.minor > maxLimit.minor;
  const payout = amount && !overLimit ? convert(amount, rate, "floor") : null;
  const deposit = amount && !overLimit ? applyBps(amount, 500n, "ceil") : null;
  const baseFee = amount && !overLimit ? applyBps(amount, 30n, "ceil") : null;
  const partnerMarkup =
    amount && !overLimit && markupBps > 0 ? applyBps(amount, BigInt(markupBps), "ceil") : null;

  const maturityLabel = useMemo(() => {
    const d = new Date(new Date(now).getTime() + days * 86400 * 1000);
    return d.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
  }, [days, now]);

  return (
    <div className="grid gap-8 lg:grid-cols-12">
      <div className="fyn-card rounded-2xl p-7 sm:p-9 lg:col-span-6">
        <div className="space-y-7">
          <div>
            <label
              htmlFor="pricer-amount"
              className="font-mono-ui block text-[11px] tracking-[0.14em] text-[#737373] uppercase"
            >
              Notional Amount (USDC)
            </label>
            <input
              id="pricer-amount"
              type="text"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              className="mt-2 h-12 w-full rounded-xl border border-white/[0.12] bg-[#0a0a0a] px-4 text-xl font-medium text-white outline-none focus:border-white/40"
            />
            <div className="mt-2.5 flex flex-wrap gap-2">
              {["5000", "10000", "25000", "50000"].map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setAmountInput(val)}
                  className="rounded-full border border-white/[0.1] bg-[#1b1b1b] px-3 py-1 font-mono-ui text-xs text-[#8c8c8c] transition hover:text-white"
                >
                  ${Number(val).toLocaleString("en-US")}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor="pricer-days"
                className="font-mono-ui text-[11px] tracking-[0.14em] text-[#737373] uppercase"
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
                className="font-mono-ui text-[11px] tracking-[0.14em] text-[#737373] uppercase"
              >
                Partner Markup ({(markupBps / 100).toFixed(2)}%)
              </label>
              <span className="font-mono-ui text-xs text-[#737373]">0% – 5% optional</span>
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
        {payout && deposit && baseFee ? (
          <>
            <div>
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <span className="text-sm font-medium text-white">Indicative Quote</span>
                <span className="font-mono-ui text-[11px] tracking-[0.12em] text-[#8c8c8c] uppercase">
                  ECB REF · {rateDate}
                </span>
              </div>

              <div className="mt-6">
                <p className="font-mono-ui text-[11px] tracking-[0.14em] text-[#737373] uppercase">
                  Guaranteed Payout
                </p>
                <p
                  key={`${amountInput}-${days}`}
                  className="fyn-swap mt-1.5 text-4xl font-normal tracking-tight text-white sm:text-5xl"
                >
                  {formatMoney(payout)}{" "}
                  <span className="text-lg font-normal text-[#8c8c8c]">EURC</span>
                </p>
              </div>

              <dl className="mt-7 divide-y divide-white/[0.06] border-t border-white/[0.06] text-[14px]">
                <div className="flex justify-between py-3">
                  <dt className="text-[#8c8c8c]">Maturity Date</dt>
                  <dd className="font-mono-ui text-white">{maturityLabel}</dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-[#8c8c8c]">Escrow Deposit (5%)</dt>
                  <dd className="font-mono-ui text-white">
                    {formatMoney(deposit, { display: "code" })}
                  </dd>
                </div>
                <div className="flex justify-between py-3">
                  <dt className="text-[#8c8c8c]">Protocol Fee (0.30%)</dt>
                  <dd className="font-mono-ui text-white">
                    {formatMoney(baseFee, { display: "code" })}
                  </dd>
                </div>
                {partnerMarkup ? (
                  <div className="flex justify-between py-3">
                    <dt className="text-[#8c8c8c]">Partner Markup Revenue</dt>
                    <dd className="font-mono-ui text-white">
                      {formatMoney(partnerMarkup, { display: "code" })}
                    </dd>
                  </div>
                ) : null}
                <div className="flex justify-between py-3">
                  <dt className="text-[#8c8c8c]">Settlement Fee</dt>
                  <dd className="font-mono-ui text-white">0.00 USDC</dd>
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
              <Link href="/demo" className="fyn-pill-dark">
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
                ? "Self-serve quotes support up to 50,000 USDC per lock. Book a demo for higher desk limits."
                : "Enter a positive USDC amount up to 50,000."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

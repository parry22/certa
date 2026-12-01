"use client";

import { useMemo, useState } from "react";
import { applyBps, convert, formatMoney, parseMoney, type Money, type Rate } from "@certa/money";

const EXAMPLES = ["25,000 USDC in 48 hours", "8,500 USDC in 7 days", "50,000 USDC in 90 days"];
const MAX = parseMoney("50000", "USDC");
const UNIT: Record<string, number> = {
  hour: 3600,
  day: 86400,
  week: 604800,
  month: 2592000,
  year: 31536000,
};

interface Parsed {
  amount: Money;
  seconds: number;
}

/** "10,000 USDC in 30 days" → amount and tenor. Hours, days, weeks, months, a year. */
function parse(text: string): Parsed | null {
  const m = text
    .toLowerCase()
    .match(
      /([\d][\d,]*(?:\.\d{1,2})?)\s*(?:usdc|\$)?\s*(?:in|for|over)\s+(\d+|a|an|one)\s*(hour|day|week|month|year)s?/,
    );
  if (!m) return null;
  const n = m[2] === "a" || m[2] === "an" || m[2] === "one" ? 1 : Number(m[2]);
  try {
    const amount = parseMoney(m[1]!.replace(/,/g, ""), "USDC");
    if (amount.minor <= 0n || n <= 0) return null;
    return { amount, seconds: n * UNIT[m[3]!]! };
  } catch {
    return null;
  }
}

function when(seconds: number, now: Date): string {
  const d = new Date(now.getTime() + seconds * 1000);
  const opts: Intl.DateTimeFormatOptions =
    seconds < 86400 * 3
      ? {
          weekday: "short",
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "UTC",
        }
      : { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" };
  return d.toLocaleString("en-GB", opts) + (seconds < 86400 * 3 ? " UTC" : "");
}

/**
 * The page's live thing: the section headline is an input. Type an amount and a horizon and
 * the indicative lock appears beneath it at interface size.
 */
export function TypeLock({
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
  const [text, setText] = useState("10,000 USDC in 30 days");
  const p = parse(text);
  const over = p !== null && p.amount.minor > MAX.minor;

  return (
    <section className="typed wrap" aria-labelledby="typed-title">
      <h2 id="typed-title" className="sr-only">
        Indicative lock calculator
      </h2>
      <label htmlFor="typed-input" className="sr-only">
        Amount and horizon, for example 10,000 USDC in 30 days
      </label>
      <div className="typed__line" data-ui>
        <input
          id="typed-input"
          className="typed__input"
          value={text}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <div className="typed__answer" data-ui aria-live="polite">
        {p && !over ? (
          <dl>
            <div>
              <dt>You receive, guaranteed</dt>
              <dd className="typed__big">
                {formatMoney(convert(p.amount, rate, "floor"))} <span>EURC</span>
              </dd>
            </div>
            <div>
              <dt>On</dt>
              <dd>{when(p.seconds, new Date(now))}</dd>
            </div>
            <div>
              <dt>Deposit, held on-chain</dt>
              <dd>{formatMoney(applyBps(p.amount, 500n, "ceil"), { display: "code" })}</dd>
            </div>
            <div>
              <dt>Fee, 0.30%</dt>
              <dd>{formatMoney(applyBps(p.amount, 30n, "ceil"), { display: "code" })}</dd>
            </div>
          </dl>
        ) : (
          <p className="typed__hint">
            {over
              ? "Above the $50,000 per-lock limit. Split it, or book a demo for larger flows."
              : "Try an amount and a horizon: “10,000 USDC in 30 days”."}
          </p>
        )}
        <p className="typed__note">
          Indicative: ECB reference rate of {rateDate}, before forward points.
        </p>
      </div>
      <div className="typed__examples">
        {EXAMPLES.map((e) => (
          <button key={e} type="button" onClick={() => setText(e)}>
            {e}
          </button>
        ))}
      </div>
    </section>
  );
}

"use client";

import { useEffect, useMemo, useState } from "react";
import type { Money, Rate } from "@certa/money";
import { quoteIndicative, type Indicative } from "./indicative";

export interface CalculatorTerms {
  feeBps: number;
  depositBps: number;
  maxPerLockUsdcMinor: string;
  counterparty: string;
}

/**
 * Figures for a calculator: shows the ECB-spot fallback at once, then the sandbox rate from
 * /api/indicative when it answers (debounced while typing). `null` amount or `disabled`
 * (over the limit) gives null.
 */
export function useIndicative(args: {
  amount: Money | null;
  tenorSeconds: number;
  fallbackRate: Rate;
  terms: CalculatorTerms;
  /** Reference time for the fallback's maturity until the API answers (keeps SSR stable). */
  nowMs: number;
  disabled?: boolean;
}): Indicative | null {
  const { amount, tenorSeconds, fallbackRate, terms, disabled } = args;
  const amountMinor = amount?.minor;
  // The page is prerendered: after mount, date maturities from the visitor's clock.
  const [nowMs, setNowMs] = useState(args.nowMs);
  useEffect(() => setNowMs(Date.now()), []);
  const [live, setLive] = useState<{ key: string; value: Indicative } | null>(null);
  const key = `${amountMinor ?? ""}:${tenorSeconds}`;

  useEffect(() => {
    if (amountMinor === undefined || disabled) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      const whole = amountMinor / 1_000_000n;
      const frac = (amountMinor % 1_000_000n).toString().padStart(6, "0");
      const q = new URLSearchParams({
        amount: `${whole}.${frac}`,
        tenorSeconds: String(tenorSeconds),
      });
      fetch(`/api/indicative?${q.toString()}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? (r.json() as Promise<Indicative>) : null))
        .then((value) => {
          if (value) setLive({ key, value });
        })
        .catch(() => {
          // Network error or aborted: the fallback stays on screen.
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [amountMinor, tenorSeconds, disabled, key]);

  const fallback = useMemo(
    () =>
      amount && !disabled
        ? quoteIndicative({
            amount,
            rate: fallbackRate,
            tenorSeconds,
            nowMs,
            terms,
            source: "ecb",
          })
        : null,
    [amount, disabled, fallbackRate, tenorSeconds, nowMs, terms],
  );

  if (!fallback) return null;
  return live && live.key === key ? live.value : fallback;
}

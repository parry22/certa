/**
 * React wrapper for <weaveos-lock-button>:
 *
 *   <LockButton apiUrl={url} token={token} customerId={id} amount="10000000" tenor={604800}
 *     onLocked={(lock) => save(lock.id)} />
 */
import { createElement, useEffect, useRef, type CSSProperties } from "react";
import {
  defineLockButton,
  type WeaveOSLockButton,
  type WidgetLock,
  type WidgetTransaction,
} from "./element.js";

export interface LockButtonProps {
  apiUrl: string;
  /** A customer token from your server (POST /v1/customer-tokens). */
  token: string;
  customerId: string;
  /** USDC notional in minor units (6 decimals): "10000000" is 10 USDC. */
  amount: string;
  /** Seconds until settlement. Default 7 days. */
  tenor?: number;
  pair?: "USDC/EURC";
  side?: "sell_base" | "buy_base";
  /** "managed" (sandbox) or "unsigned" (your wallet signs via onTransactions). */
  execution?: "managed" | "unsigned";
  theme?: "light" | "dark" | "auto";
  termsUrl?: string;
  counterparty?: string;
  locale?: string;
  className?: string;
  style?: CSSProperties;
  onLocked?: (lock: WidgetLock) => void;
  onTransactions?: (txs: WidgetTransaction[]) => Promise<void>;
  onError?: (e: { code: string; message: string }) => void;
}

export function LockButton(p: LockButtonProps) {
  const ref = useRef<WeaveOSLockButton | null>(null);
  useEffect(() => defineLockButton(), []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.onLocked = p.onLocked ?? null;
    el.onTransactions = p.onTransactions ?? null;
    const onError = (e: Event) => p.onError?.((e as CustomEvent).detail);
    el.addEventListener("weaveos-error", onError);
    return () => el.removeEventListener("weaveos-error", onError);
  }, [p.onLocked, p.onTransactions, p.onError]);
  return createElement("weaveos-lock-button", {
    ref,
    "api-url": p.apiUrl,
    token: p.token,
    "customer-id": p.customerId,
    amount: p.amount,
    tenor: p.tenor !== undefined ? String(p.tenor) : undefined,
    pair: p.pair,
    side: p.side,
    execution: p.execution,
    theme: p.theme ?? "auto",
    "terms-url": p.termsUrl,
    counterparty: p.counterparty,
    locale: p.locale,
    class: p.className,
    style: p.style,
  });
}

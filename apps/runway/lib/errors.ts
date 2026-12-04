/**
 * Every failure, in plain words. API errors keep the API's own message (it is written for
 * people) under a short title and a next step; anything else becomes a generic sentence.
 * Stacks are logged on the server, never shown.
 */
import { MoneyError } from "@certa/money";
import { CertaError } from "@certa-fx/sdk";
import type { ActionResult, UserError } from "./types";

const WORDS: Record<string, { title: string; hint?: string }> = {
  INVALID_REQUEST: { title: "Something in the request is not right" },
  UNAUTHORIZED: {
    title: "You are signed out",
    hint: "Sign in again: with Google, with a valid sk_test_ key, or with a new sandbox account.",
  },
  FORBIDDEN: {
    title: "Not allowed",
    hint: "Use a key with every scope, like the one sandbox sign-up gives you, or an organisation where you are owner or admin.",
  },
  NOT_FOUND: { title: "Not found", hint: "It may belong to another organisation or mode." },
  CONFLICT: { title: "That already exists" },
  IDEMPOTENCY_KEY_REUSED: {
    title: "This step was already tried with other details",
    hint: "Nothing was done twice. Start the step again.",
  },
  IDEMPOTENCY_KEY_IN_USE: {
    title: "The first attempt is still running",
    hint: "Wait a few seconds, then retry: you will get its result.",
  },
  RATE_LIMITED: { title: "Too many requests", hint: "Wait a moment, then try again." },
  TENOR_OUT_OF_RANGE: { title: "That maturity is out of range" },
  STALE_PRICE: {
    title: "Prices are not fresh enough to quote",
    hint: "Try again in a few seconds.",
  },
  FEEDS_DISAGREE: { title: "Price sources disagree right now", hint: "Try again shortly." },
  LIMIT_EXCEEDED: {
    title: "Over a limit",
    hint: "Lock a smaller amount, or wait for a lock to settle.",
  },
  INSUFFICIENT_LIQUIDITY: {
    title: "The pool cannot take this lock right now",
    hint: "Try a smaller amount or a shorter maturity, or retry later.",
  },
  KYB_REQUIRED: {
    title: "Your company's checks are not approved yet",
    hint: "See Account. In the sandbox they pass on their own within a minute.",
  },
  QUOTE_EXPIRED: {
    title: "The quote expired",
    hint: "Quotes are firm for 30 seconds. Get a new one.",
  },
  QUOTE_USED: { title: "This quote was already locked", hint: "Each quote locks once." },
  PRICE_MOVED: {
    title: "The exit price moved",
    hint: "Nothing was cancelled. Check the new price and confirm again if it suits you.",
  },
  WRONG_STATE: { title: "Not possible in the lock's current state" },
  NOT_AVAILABLE_IN_MODE: { title: "Not available in this environment" },
  PARTNER_NOT_ACTIVE: {
    title: "A markup needs an activated payout address",
    hint: "A markup above 0 needs your organisation's payout address activated on FeeRouter first, in any mode. Quote without a markup, or ask WeaveOS to activate it.",
  },
  WALLET_SCREENING_FAILED: {
    title: "A wallet did not pass screening",
    hint: "Contact support and quote the request id.",
  },
  TRANSACTION_FAILED: {
    title: "The transaction did not go through",
    hint: "Most often the wallet lacks test USDC for the deposit, fee or gas, or the token it delivers. Use the faucet on Account; tick EURC for locks that deliver EURC.",
  },
  FAUCET_EMPTY: { title: "The sandbox faucet is empty", hint: "Try again later." },
  UNAVAILABLE: { title: "A service is unavailable", hint: "Retry in a little while." },
  INTERNAL: {
    title: "Something went wrong on the API's side",
    hint: "It has been logged. Quote the request id if you contact support.",
  },
  NETWORK_ERROR: {
    title: "Could not reach the API",
    hint: "Check that the sandbox API is running and CERTA_API_URL points at it.",
  },
  TIMEOUT: { title: "Still waiting", hint: "Refresh in a moment." },
  SECRET_NOT_REPLAYED: { title: "The one-time secret was lost on the way" },
  HTTP_ERROR: { title: "The API gave an unexpected answer" },
};

/** An error of the app's own (not from the API). */
export function appError(code: string, title: string, message: string, hint?: string): UserError {
  return { code, title, message, ...(hint ? { hint } : {}) };
}

export function toUserError(e: unknown): UserError {
  if (e instanceof CertaError) {
    const w = WORDS[e.code] ?? { title: "The request was refused" };
    return {
      code: e.code,
      title: w.title,
      message: e.message,
      ...(w.hint ? { hint: w.hint } : {}),
      requestId: e.requestId,
    };
  }
  if (e instanceof MoneyError) {
    return appError("INVALID_AMOUNT", "That amount is not valid", e.message);
  }
  console.error("[runway] unexpected error", e);
  return appError(
    "UNEXPECTED",
    "Something went wrong",
    "An unexpected error happened in the app. Try again.",
  );
}

/** Run an action body; any throw becomes a plain-words error. */
export async function attempt<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    return { ok: false, error: e instanceof AppFailure ? e.error : toUserError(e) };
  }
}

/** Thrown inside `attempt` for the app's own refusals. */
export class AppFailure extends Error {
  constructor(readonly error: UserError) {
    super(error.message);
  }
}

export function fail(code: string, title: string, message: string, hint?: string): never {
  throw new AppFailure(appError(code, title, message, hint));
}

/**
 * API errors in plain language. The API's `code` picks the title and what to do next (from
 * the docs' errors page); its `message` says what happened in this case.
 */
import { DOCS_URL } from "./links";

export interface UiError {
  code: string;
  title: string;
  /** What happened, usually the API's own message. */
  message: string;
  /** What to do about it. */
  hint: string | null;
  field: string | null;
  requestId: string | null;
  /** The code's entry on the docs' errors page, for API codes. */
  docsUrl: string | null;
}

const PLAIN: Record<string, { title: string; hint: string | null }> = {
  INVALID_REQUEST: { title: "Check the form", hint: "Fix the field named below and try again." },
  UNAUTHORIZED: {
    title: "Sign in again",
    hint: "The API key is unknown, revoked or expired. Sign in with a current sk_test_ key.",
  },
  FORBIDDEN: {
    title: "Not allowed with this key",
    hint: "The key is valid but lacks the scope for this, or the object belongs to another organisation.",
  },
  NOT_FOUND: {
    title: "Not found",
    hint: "Nothing with that id in this organisation. Sandbox and live objects are separate.",
  },
  CONFLICT: {
    title: "Already exists",
    hint: "Something with the same reference exists already, for example a customer's external id.",
  },
  IDEMPOTENCY_KEY_REUSED: {
    title: "Request already used",
    hint: "This form was sent before with different values. Reload the page and try again.",
  },
  IDEMPOTENCY_KEY_IN_USE: {
    title: "Still working on it",
    hint: "The same request is still running. Wait a moment, then try again.",
  },
  RATE_LIMITED: { title: "Too many requests", hint: "Wait a little, then try again." },
  TENOR_OUT_OF_RANGE: {
    title: "Tenor out of range",
    hint: "Pick a settlement date within the range in the message.",
  },
  STALE_PRICE: {
    title: "Prices are updating",
    hint: "The price feeds have not updated recently enough to quote safely. Try again in a few seconds.",
  },
  FEEDS_DISAGREE: {
    title: "Price feeds disagree",
    hint: "The feeds disagree by more than allowed, so no quote is given. Try again shortly.",
  },
  LIMIT_EXCEEDED: {
    title: "Over a limit",
    hint: "This lock would go over a customer or organisation limit. The overview shows how much room is left.",
  },
  INSUFFICIENT_LIQUIDITY: {
    title: "Not enough liquidity right now",
    hint: "Try a smaller amount or a shorter tenor, or try again later.",
  },
  KYB_REQUIRED: {
    title: "Customer checks not passed",
    hint: "Start the customer's KYB on their page and wait until it shows Approved.",
  },
  QUOTE_EXPIRED: {
    title: "Quote expired",
    hint: "Quotes are firm for 30 seconds. Get a new quote and lock it straight away.",
  },
  QUOTE_USED: { title: "Quote already locked", hint: "Each quote locks once. Get a new quote." },
  PRICE_MOVED: {
    title: "Exit price moved",
    hint: "The early exit now costs more than the maxCost sent, so nothing was signed, sent or changed. Preview again and confirm the new cost with a new Idempotency-Key.",
  },
  WRONG_STATE: {
    title: "Not possible in this state",
    hint: "The lock's status does not allow this any more.",
  },
  NOT_AVAILABLE_IN_MODE: {
    title: "Not available in this mode",
    hint: "This works only in the sandbox (or only live).",
  },
  PARTNER_NOT_ACTIVE: {
    title: "Markup not activated yet",
    hint: "A markup above 0 needs your organisation's payout address activated on FeeRouter first, in any mode. Ask Certa to activate it, or quote with a 0 bps markup. In a local sandbox, POST /v1/sandbox/partner/activate does it.",
  },
  WALLET_SCREENING_FAILED: {
    title: "Wallet refused",
    hint: "Wallet screening refused this wallet. Contact support with the request id.",
  },
  TRANSACTION_FAILED: {
    title: "Transaction failed",
    hint: "An on-chain transaction sent for you failed; the lock is unchanged. Fund the customer's wallet and try again.",
  },
  FAUCET_EMPTY: {
    title: "Faucet empty",
    hint: "The sandbox faucet is out of test funds. Try again later.",
  },
  UNAVAILABLE: { title: "Service unavailable", hint: "A dependency is down. Try again shortly." },
  INTERNAL: {
    title: "Something went wrong on our side",
    hint: "It has been logged. Contact support with the request id if it keeps happening.",
  },
  // The SDK's own codes.
  NETWORK_ERROR: {
    title: "Cannot reach the API",
    hint: "Check that the sandbox API is running and CERTA_API_URL points at it.",
  },
  TIMEOUT: { title: "Timed out", hint: "Try again." },
  SECRET_NOT_REPLAYED: {
    title: "Secret not shown again",
    hint: "The first response was lost and secrets are never repeated. Create or rotate again.",
  },
};

/** SDK-only codes have no entry on the docs' errors page. */
const SDK_CODES = new Set(["NETWORK_ERROR", "TIMEOUT", "SECRET_NOT_REPLAYED", "HTTP_ERROR"]);

/** Any thrown value as a UiError. A CertaError (or anything shaped like one) keeps its code. */
export function explainError(e: unknown): UiError {
  if (e && typeof e === "object" && "code" in e && "message" in e) {
    const x = e as {
      code: unknown;
      message: unknown;
      field?: unknown;
      requestId?: unknown;
    };
    if (typeof x.code === "string" && typeof x.message === "string") {
      const plain = PLAIN[x.code];
      return {
        code: x.code,
        title: plain?.title ?? "Request refused",
        message: x.message,
        hint: plain?.hint ?? null,
        field: typeof x.field === "string" ? x.field : null,
        requestId: typeof x.requestId === "string" ? x.requestId : null,
        docsUrl:
          plain && !SDK_CODES.has(x.code) ? `${DOCS_URL}/errors#${x.code.toLowerCase()}` : null,
      };
    }
  }
  return {
    code: "UNEXPECTED",
    title: "Something went wrong",
    message: e instanceof Error ? e.message : "An unexpected error occurred.",
    hint: "Try again. If it keeps happening, check the dashboard's server log.",
    field: null,
    requestId: null,
    docsUrl: null,
  };
}

/** A form-level error that never reached the API. */
export function formError(message: string, field: string | null = null): UiError {
  return {
    code: "FORM",
    title: "Check the form",
    message,
    hint: null,
    field,
    requestId: null,
    docsUrl: null,
  };
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: UiError };

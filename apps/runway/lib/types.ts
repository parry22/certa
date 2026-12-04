/**
 * Plain data that crosses from server actions to client components. No secrets: the API key
 * never appears here.
 */

/** An API or app error in plain words. Never a stack. */
export interface UserError {
  /** The API's error code (`QUOTE_EXPIRED`…), or the app's own (`NO_COMPANY`…). */
  code: string;
  title: string;
  message: string;
  /** What to do next, when there is something to do. */
  hint?: string;
  requestId?: string | null;
}

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: UserError };

/** Product limits from @certa/config, as the client forms need them. */
export interface AppLimits {
  /** Largest single lock, USDC minor units. */
  maxPerLockUsdcMinor: string;
  minTenorSeconds: number;
  maxTenorSeconds: number;
  quoteTtlSeconds: number;
}

export type Side = "sell_base" | "buy_base";

/** A firm quote as the forms show it. Amounts are minor-unit strings. */
export interface QuoteView {
  id: string;
  side: Side;
  usdcNotional: string;
  deliverAmount: string;
  receiveAmount: string;
  /** EURC per USDC. */
  rate: string;
  fee: string;
  partnerMarkup: string;
  deposit: string;
  maturity: string;
  /** Window locks: when drawdowns may start; null for a regular lock. */
  windowStart: string | null;
  expiresAt: string;
  wallet: string;
  /** The server's clock when the quote came back, to correct the countdown for skew. */
  serverNow: string;
  counterparty: string;
}

export interface QuoteInput {
  side: Side;
  /** USDC, as typed ("10,000" or "2500.50"). */
  amount: string;
  /** Send this or `maturity`. */
  tenorSeconds?: number;
  /** ISO timestamp. */
  maturity?: string;
  /** Window locks: when the rate can start being used in parts. Default "none". */
  window?: import("./window").WindowChoice;
}

/** A drawdown WeaveOS sent for the sandbox wallet: what moves, and what will be left. */
export interface DrawdownView {
  usdcAmount: string;
  deliverAmount: string;
  receiveAmount: string;
  depositReleased: string;
  remaining: {
    usdcNotional: string;
    deliverAmount: string;
    receiveAmount: string;
    deposit: string;
  };
  submitted: string[];
}

/** An early-exit price: what cancelling costs and where the money comes from. */
export interface ExitPrice {
  lockId: string;
  cost: string;
  /** Paid from the deposit: min(cost, deposit). */
  fromDeposit: string;
  /** Deposit returned. */
  refund: string;
  /** Paid by the customer beyond the deposit. */
  fromCustomer: string;
  expiresAt: string;
  serverNow: string;
  submitted: string[];
}

/**
 * A confirmed early exit, or a refusal. On `PRICE_MOVED` (the exit now costs more than the
 * price the user confirmed) nothing changed: `moved` has the cost they saw and a fresh price to
 * confirm again, or `price: null` when repricing failed too.
 */
export type ExitResult =
  | { ok: true; data: ExitPrice }
  | {
      ok: false;
      error: UserError;
      moved?: { previous: string; cost: string; price: ExitPrice | null };
    };

export interface FaucetView {
  wallet: string;
  usdc: string;
  eurc: string;
  submitted: string[];
  nextAvailableAt: string;
}

/** The one error shape of the public API: code, message, field, docsUrl, requestId. */
export type ErrorCode =
  | "INVALID_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "IDEMPOTENCY_KEY_REUSED"
  | "IDEMPOTENCY_KEY_IN_USE"
  | "RATE_LIMITED"
  | "TENOR_OUT_OF_RANGE"
  | "STALE_PRICE"
  | "FEEDS_DISAGREE"
  | "LIMIT_EXCEEDED"
  | "INSUFFICIENT_LIQUIDITY"
  | "KYB_REQUIRED"
  | "QUOTE_EXPIRED"
  | "QUOTE_USED"
  | "PRICE_MOVED"
  | "WRONG_STATE"
  | "NOT_AVAILABLE_IN_MODE"
  | "PARTNER_NOT_ACTIVE"
  | "WALLET_SCREENING_FAILED"
  | "TRANSACTION_FAILED"
  | "FAUCET_EMPTY"
  | "UNAVAILABLE"
  | "INTERNAL";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly field: string | null = null,
    readonly detail?: Record<string, unknown>,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new ApiError(404, "NOT_FOUND", `No such ${what}.`);
export const wrongState = (message: string) => new ApiError(409, "WRONG_STATE", message);

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  field: string | null;
  docsUrl: string;
  requestId: string;
  detail?: Record<string, unknown>;
}

export function errorBody(e: ApiError, requestId: string, docsBase: string): ErrorBody {
  return {
    code: e.code,
    message: e.message,
    field: e.field,
    docsUrl: `${docsBase}/errors#${e.code.toLowerCase()}`,
    requestId,
    ...(e.detail ? { detail: e.detail } : {}),
  };
}

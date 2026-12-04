/**
 * How the API's answer to POST /v1/site/interest becomes what the waitlist form shows.
 * Pure, so every status is tested (lib/waitlist.test.ts).
 */
export interface WaitlistState {
  status: "idle" | "ok" | "error";
  message?: string;
  /** Which field the error is about, so the form can mark it. */
  field?: "email" | "company" | "volume";
}

export const SAVED_MESSAGE = "Your request is saved for when the pool opens on mainnet.";

/** The API's error body (packages/api-spec/openapi.yaml, Error), read defensively. */
interface ErrorBody {
  code?: string | null;
  field?: string | null;
  error?: { code?: string | null; field?: string | null };
}

export function waitlistResult(
  status: number,
  retryAfter: string | null,
  body: unknown,
): WaitlistState {
  if (status === 202 || (status >= 200 && status < 300)) {
    return { status: "ok", message: SAVED_MESSAGE };
  }
  const b = (body && typeof body === "object" ? body : {}) as ErrorBody;
  const code = b.code ?? b.error?.code ?? undefined;
  const field = b.field ?? b.error?.field ?? undefined;

  if (status === 429) {
    const retry = Number.parseInt(retryAfter ?? "", 10);
    const wait =
      Number.isFinite(retry) && retry > 0
        ? ` Try again in about ${Math.max(1, Math.ceil(retry / 60))} minute${retry > 60 ? "s" : ""}.`
        : " Try again later.";
    return {
      status: "error",
      message: `Too many sign-ups from this network in the last hour.${wait}`,
    };
  }
  if (status === 409 && code === "IDEMPOTENCY_KEY_IN_USE") {
    // The same submission is still being saved (an earlier try timed out here, not there).
    // Sending again reuses the key, so it is never recorded twice.
    return {
      status: "error",
      message: "Your sign-up is still being saved. Send it again in a few seconds to confirm.",
    };
  }
  if (status === 400) {
    if (field === "email") {
      return { status: "error", field: "email", message: "Enter a valid email address." };
    }
    return { status: "error", message: "The sign-up was refused. Check the fields and try again." };
  }
  return {
    status: "error",
    message: "The sign-up service had a problem. Nothing was saved; try again later.",
  };
}

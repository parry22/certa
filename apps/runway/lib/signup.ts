/**
 * POST /v1/sandbox/signup from this app's server. The SDK's `Certa.signup` sends neither the
 * visitor's address nor a timeout: hosted, every visitor would then share this server's
 * address and so the API's 5 sign-ups an hour, and a hung API would hang the form. This sends
 * the visitor's IP as X-Forwarded-For (the API believes it only from addresses in its
 * API_TRUST_PROXY), one Idempotency-Key per submission, and gives up after `timeoutMs`.
 */
import { CertaError, type SandboxAccount } from "@certa-fx/sdk";

export async function sandboxSignup(
  baseUrl: string,
  body: { email: string; organisationName: string },
  opts: {
    idempotencyKey: string;
    forwardedFor?: string | null;
    timeoutMs?: number;
    fetch?: typeof fetch;
  },
): Promise<SandboxAccount> {
  const f = opts.fetch ?? globalThis.fetch.bind(globalThis);
  let res: Response;
  try {
    res = await f(`${baseUrl.replace(/\/+$/, "")}/v1/sandbox/signup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "idempotency-key": opts.idempotencyKey,
        ...(opts.forwardedFor ? { "x-forwarded-for": opts.forwardedFor } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
      cache: "no-store",
    });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new CertaError({
      status: 0,
      code: timedOut ? "TIMEOUT" : "NETWORK_ERROR",
      message: timedOut ? "The sandbox API did not answer in time." : "Cannot reach the API.",
    });
  }
  if (!res.ok) throw await CertaError.from(res);
  return (await res.json()) as SandboxAccount;
}

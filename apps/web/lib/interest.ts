import { isInterestKind, type InterestKind } from "./links";

/**
 * Waitlist and demo requests (decision W8): the site posts to the API's unauthenticated
 * `POST /v1/site/interest`, which stores the request; no email is sent. Pure so it can be
 * tested with a fake fetch; the server action in app/demo/actions.ts calls it.
 */

export interface InterestPayload {
  kind: InterestKind;
  email: string;
  company?: string;
  volume?: string;
  message?: string;
  locale?: string;
  source?: string;
}

/** Idempotency-Key header: 8–255 printable ASCII characters (required by the API). */
export function isIdempotencyKey(v: unknown): v is string {
  return typeof v === "string" && /^[\x21-\x7e]{8,255}$/.test(v);
}

export type InterestState =
  { status: "idle" } | { status: "sent" } | { status: "error"; message: string };

const TIMEOUT_MS = 8_000;
const UNAVAILABLE = "We could not send your request just now. Please try again in a moment.";

function trimmed(v: FormDataEntryValue | null, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
}

/** Build the payload from the demo form, or an error message for the visitor. */
export function payloadFromForm(form: FormData): InterestPayload | { error: string } {
  const email = trimmed(form.get("email"), 254);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: "Enter a valid work email address." };
  }
  const kindRaw = form.get("kind");
  const product = trimmed(form.get("product"), 60);
  return {
    kind: isInterestKind(kindRaw) ? kindRaw : "demo",
    email,
    company: trimmed(form.get("company"), 200),
    volume: trimmed(form.get("volume"), 60),
    message: product ? `Primary use case: ${product}` : undefined,
    locale: "en",
    source: trimmed(form.get("source"), 100) ?? "web:/demo",
  };
}

/**
 * `idempotencyKey` is one per form submission, reused when the visitor retries the same
 * submission, so a retry after a timeout never records the request twice. `forwardedFor` is
 * the visitor's IP (see visitor-ip.ts), sent as X-Forwarded-For so the API's 10-an-hour limit
 * counts each visitor rather than this server.
 */
export async function submitInterest(
  payload: InterestPayload,
  opts: {
    apiUrl: string;
    idempotencyKey: string;
    forwardedFor?: string | null;
    fetchImpl?: typeof fetch;
  },
): Promise<InterestState> {
  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`${opts.apiUrl.replace(/\/$/, "")}/v1/site/interest`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "idempotency-key": opts.idempotencyKey,
        ...(opts.forwardedFor ? { "x-forwarded-for": opts.forwardedFor } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    return { status: "error", message: UNAVAILABLE };
  }
  if (res.status === 202 || res.ok) return { status: "sent" };
  if (res.status === 429) {
    const after = Number(res.headers.get("retry-after"));
    const wait =
      Number.isFinite(after) && after > 0
        ? after >= 120
          ? `${Math.ceil(after / 60)} minutes`
          : `${Math.ceil(after)} seconds`
        : "a minute";
    return { status: "error", message: `Too many requests. Please try again in ${wait}.` };
  }
  if (res.status === 400 || res.status === 422) {
    let detail: string | undefined;
    try {
      const body = (await res.json()) as { message?: unknown };
      if (typeof body.message === "string" && body.message.length < 200) detail = body.message;
    } catch {
      // no JSON body
    }
    return {
      status: "error",
      message: detail ?? "Please check your details and try again.",
    };
  }
  return { status: "error", message: UNAVAILABLE };
}

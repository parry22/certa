"use server";

import { headers } from "next/headers";
import { apiBaseUrl } from "../lib/urls";
import { visitorIp } from "../lib/visitor-ip";
import { waitlistResult, type WaitlistState } from "../lib/waitlist";

// The API's limits (packages/api-spec/openapi.yaml, SiteInterestRequest).
const EMAIL_MAX = 254;
const COMPANY_MAX = 200;
const VOLUME_MAX = 100;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Idempotency-Key header: 8–255 printable ASCII characters (required by the API). */
function isIdempotencyKey(v: unknown): v is string {
  return typeof v === "string" && /^[\x21-\x7e]{8,255}$/.test(v);
}

/** Join the mainnet waitlist: POST /v1/site/interest on the Certa API, server to server. */
export async function joinWaitlist(_prev: WaitlistState, form: FormData): Promise<WaitlistState> {
  const text = (name: string) => {
    const v = form.get(name);
    return typeof v === "string" ? v.trim() : "";
  };
  // A field people never see; bots fill it. Pretend it worked and send nothing.
  if (text("website")) return { status: "ok" };

  const email = text("email");
  const company = text("company");
  const volume = text("volume");
  if (!email || email.length > EMAIL_MAX || !EMAIL_RE.test(email)) {
    return { status: "error", field: "email", message: "Enter a valid email address." };
  }
  if (company.length > COMPANY_MAX) {
    return {
      status: "error",
      field: "company",
      message: "Keep the company name under 200 characters.",
    };
  }
  if (volume.length > VOLUME_MAX) {
    return { status: "error", field: "volume", message: "Choose one of the listed amounts." };
  }

  const api = apiBaseUrl();
  if (!api) {
    // A hosted build without CERTA_API_URL: say so rather than post to localhost.
    console.error("[pool] CERTA_API_URL is not set; the waitlist cannot be saved.");
    return {
      status: "error",
      message: "The waitlist is not available right now. Nothing was saved; try again later.",
    };
  }

  const body: Record<string, string> = { kind: "pool", email, source: "/pool" };
  if (company) body.company = company;
  if (volume) body.volume = volume;

  // The API rate-limits by address (10 an hour): count the visitor, not this server. It believes
  // the header only when this server's address is in its API_TRUST_PROXY.
  const ip = visitorIp(await headers());
  const sentKey = form.get("idempotencyKey");

  let res: Response;
  try {
    res = await fetch(`${api}/v1/site/interest`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        // One per submission, sent by the form and reused on a retry, so a retry is never
        // recorded twice. Generated here only if the form did not send one.
        "idempotency-key": isIdempotencyKey(sentKey) ? sentKey : crypto.randomUUID(),
        ...(ip ? { "x-forwarded-for": ip } : {}),
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    return {
      status: "error",
      message: "We could not reach the sign-up service. Try again in a few minutes.",
    };
  }

  let json: unknown = null;
  if (!res.ok) {
    try {
      json = await res.json();
    } catch {
      json = null;
    }
  }
  return waitlistResult(res.status, res.headers.get("retry-after"), json);
}

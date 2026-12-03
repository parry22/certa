"use server";

import { headers } from "next/headers";
import { visitorIp } from "../lib/visitor-ip";

export interface WaitlistState {
  status: "idle" | "ok" | "error";
  message?: string;
  /** Which field the error is about, so the form can mark it. */
  field?: "email" | "company" | "volume";
}

// The API's limits (packages/api-spec/openapi.yaml, SiteInterestRequest).
const EMAIL_MAX = 254;
const COMPANY_MAX = 200;
const VOLUME_MAX = 100;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Idempotency-Key header: 8–255 printable ASCII characters (required by the API). */
function isIdempotencyKey(v: unknown): v is string {
  return typeof v === "string" && /^[\x21-\x7e]{8,255}$/.test(v);
}

function apiUrl(): string {
  return (process.env.CERTA_API_URL || "http://localhost:4000").replace(/\/+$/, "");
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

  const body: Record<string, string> = { kind: "pool", email, source: "/pool" };
  if (company) body.company = company;
  if (volume) body.volume = volume;

  // The API rate-limits by address (10 an hour): count the visitor, not this server. It believes
  // the header only when this server's address is in its API_TRUST_PROXY.
  const ip = visitorIp(await headers());
  const sentKey = form.get("idempotencyKey");

  let res: Response;
  try {
    res = await fetch(`${apiUrl()}/v1/site/interest`, {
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

  if (res.status === 202 || res.ok) {
    return {
      status: "ok",
      message: "Your request is saved for when the pool opens on mainnet.",
    };
  }
  if (res.status === 429) {
    const retry = Number.parseInt(res.headers.get("retry-after") ?? "", 10);
    const wait =
      Number.isFinite(retry) && retry > 0
        ? ` Try again in about ${Math.max(1, Math.ceil(retry / 60))} minute${retry > 60 ? "s" : ""}.`
        : " Try again later.";
    return {
      status: "error",
      message: `Too many sign-ups from this network in the last hour.${wait}`,
    };
  }
  if (res.status === 400) {
    let field: string | undefined;
    try {
      const b = (await res.json()) as { field?: string | null; error?: { field?: string | null } };
      field = b.field ?? b.error?.field ?? undefined;
    } catch {
      field = undefined;
    }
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

import { describe, expect, it } from "vitest";
import {
  isIdempotencyKey,
  payloadFromForm,
  submitInterest,
  type InterestPayload,
} from "./interest";

const payload: InterestPayload = { kind: "pool", email: "a@b.co", locale: "en" };

interface Seen {
  url?: string;
  body?: string;
  key?: string | null;
  forwardedFor?: string | null;
}

function fakeFetch(res: Response, seen: Seen = {}): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.url = String(url);
    seen.body = String(init?.body);
    seen.key = new Headers(init?.headers).get("idempotency-key");
    seen.forwardedFor = new Headers(init?.headers).get("x-forwarded-for");
    return res;
  }) as typeof fetch;
}

describe("submitInterest", () => {
  it("posts JSON to /v1/site/interest and reports success on 202", async () => {
    const seen: Seen = {};
    const r = await submitInterest(payload, {
      apiUrl: "http://api.test/",
      idempotencyKey: "submission-1",
      fetchImpl: fakeFetch(Response.json({ received: true }, { status: 202 }), seen),
    });
    expect(r).toEqual({ status: "sent" });
    expect(seen.url).toBe("http://api.test/v1/site/interest");
    expect(JSON.parse(seen.body!)).toMatchObject({ kind: "pool", email: "a@b.co" });
    expect(seen.key).toBe("submission-1");
  });

  it("forwards the visitor's address as X-Forwarded-For, and nothing when unknown", async () => {
    const seen: Seen = {};
    const ok = () => Response.json({ received: true }, { status: 202 });
    await submitInterest(payload, {
      apiUrl: "http://api.test",
      idempotencyKey: "submission-1",
      forwardedFor: "203.0.113.7",
      fetchImpl: fakeFetch(ok(), seen),
    });
    expect(seen.forwardedFor).toBe("203.0.113.7");
    await submitInterest(payload, {
      apiUrl: "http://api.test",
      idempotencyKey: "submission-1",
      forwardedFor: null,
      fetchImpl: fakeFetch(ok(), seen),
    });
    expect(seen.forwardedFor).toBeNull();
  });

  it("explains a 429 with Retry-After", async () => {
    const r = await submitInterest(payload, {
      apiUrl: "http://api.test",
      idempotencyKey: "submission-1",
      fetchImpl: fakeFetch(new Response(null, { status: 429, headers: { "retry-after": "30" } })),
    });
    expect(r).toEqual({
      status: "error",
      message: "Too many requests. Please try again in 30 seconds.",
    });
  });

  it("shows the API's message on 422", async () => {
    const r = await submitInterest(payload, {
      apiUrl: "http://api.test",
      idempotencyKey: "submission-1",
      fetchImpl: fakeFetch(Response.json({ message: "email is invalid" }, { status: 422 })),
    });
    expect(r).toEqual({ status: "error", message: "email is invalid" });
  });

  it("reports a network failure without throwing", async () => {
    const r = await submitInterest(payload, {
      apiUrl: "http://api.test",
      idempotencyKey: "submission-1",
      fetchImpl: (() => Promise.reject(new Error("down"))) as typeof fetch,
    });
    expect(r.status).toBe("error");
  });
});

describe("payloadFromForm", () => {
  it("keeps the kind and records the use case", () => {
    const f = new FormData();
    f.set("kind", "partners");
    f.set("email", " ops@platform.io ");
    f.set("product", "Partner API");
    expect(payloadFromForm(f)).toMatchObject({
      kind: "partners",
      email: "ops@platform.io",
      message: "Primary use case: Partner API",
    });
  });

  it("rejects a bad email and an unknown kind falls back to demo", () => {
    const f = new FormData();
    f.set("email", "nope");
    expect(payloadFromForm(f)).toEqual({ error: "Enter a valid work email address." });
    f.set("email", "x@y.zz");
    f.set("kind", "admin");
    expect(payloadFromForm(f)).toMatchObject({ kind: "demo" });
  });
});

describe("isIdempotencyKey", () => {
  it("accepts 8–255 printable characters only", () => {
    expect(isIdempotencyKey("0f8fad5b-d9cb-469f-a165-70867728950e")).toBe(true);
    expect(isIdempotencyKey("short")).toBe(false);
    expect(isIdempotencyKey("has space in it")).toBe(false);
    expect(isIdempotencyKey("x".repeat(256))).toBe(false);
    expect(isIdempotencyKey(null)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { WeaveOSError } from "@weaveos/sdk";
import { sandboxSignup } from "../lib/signup";

const ACCOUNT = {
  organisation: { id: "00000000-0000-4000-8000-000000000001", name: "Acme" },
  apiKey: { secret: `sk_test_${"a".repeat(40)}` },
};
const BODY = { email: "dev@example.com", organisationName: "Acme" };

function recorder(res: () => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return res();
  }) as unknown as typeof fetch;
  return { calls, f };
}

describe("sandboxSignup", () => {
  it("forwards the visitor's address with one Idempotency-Key and a timeout", async () => {
    const { calls, f } = recorder(() => Response.json(ACCOUNT, { status: 201 }));
    const out = await sandboxSignup("https://sandbox.example.com/", BODY, {
      idempotencyKey: "key-1",
      forwardedFor: "203.0.113.7",
      fetch: f,
    });
    expect(out).toEqual(ACCOUNT);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://sandbox.example.com/v1/sandbox/signup");
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h["x-forwarded-for"]).toBe("203.0.113.7");
    expect(h["idempotency-key"]).toBe("key-1");
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual(BODY);
  });

  it("sends no X-Forwarded-For when the visitor's address is unknown", async () => {
    const { calls, f } = recorder(() => Response.json(ACCOUNT, { status: 201 }));
    await sandboxSignup("https://sandbox.example.com", BODY, {
      idempotencyKey: "k",
      forwardedFor: null,
      fetch: f,
    });
    expect(calls[0]!.init.headers).not.toHaveProperty("x-forwarded-for");
  });

  it("turns the API's refusal into a WeaveOSError with its code", async () => {
    const { f } = recorder(() =>
      Response.json({ code: "RATE_LIMITED", message: "Too many sign-ups." }, { status: 429 }),
    );
    const err = await sandboxSignup("https://sandbox.example.com", BODY, {
      idempotencyKey: "k",
      fetch: f,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WeaveOSError);
    expect((err as WeaveOSError).code).toBe("RATE_LIMITED");
    expect((err as WeaveOSError).status).toBe(429);
  });

  it("reports a timeout and an unreachable API with the SDK's codes", async () => {
    const timeout = (async () => {
      throw new DOMException("timed out", "TimeoutError");
    }) as unknown as typeof fetch;
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const a = await sandboxSignup("https://x", BODY, { idempotencyKey: "k", fetch: timeout }).catch(
      (e: unknown) => e,
    );
    const b = await sandboxSignup("https://x", BODY, { idempotencyKey: "k", fetch: down }).catch(
      (e: unknown) => e,
    );
    expect((a as WeaveOSError).code).toBe("TIMEOUT");
    expect((b as WeaveOSError).code).toBe("NETWORK_ERROR");
  });
});

import { describe, expect, it } from "vitest";
import { SAVED_MESSAGE, waitlistResult } from "./waitlist";

describe("waitlistResult", () => {
  it("confirms a saved request", () => {
    expect(waitlistResult(202, null, { received: true })).toEqual({
      status: "ok",
      message: SAVED_MESSAGE,
    });
  });

  it("says a sign-up still in flight is being saved, not that nothing was saved", () => {
    const r = waitlistResult(409, null, {
      code: "IDEMPOTENCY_KEY_IN_USE",
      message: "A request with that Idempotency-Key is still running. Retry shortly.",
      field: "Idempotency-Key",
    });
    expect(r.status).toBe("error");
    expect(r.message).toMatch(/still being saved/);
    expect(r.message).not.toMatch(/Nothing was saved/);
  });

  it("marks the email field on a 400 about it", () => {
    expect(waitlistResult(400, null, { code: "INVALID_REQUEST", field: "email" })).toEqual({
      status: "error",
      field: "email",
      message: "Enter a valid email address.",
    });
    expect(waitlistResult(400, null, null).field).toBeUndefined();
  });

  it("turns Retry-After into minutes", () => {
    expect(waitlistResult(429, "90", null).message).toMatch(/about 2 minutes\.$/);
    expect(waitlistResult(429, "30", null).message).toMatch(/about 1 minute\.$/);
    expect(waitlistResult(429, null, null).message).toMatch(/Try again later\.$/);
  });

  it("reports anything else as not saved", () => {
    expect(waitlistResult(500, null, null).message).toMatch(/Nothing was saved/);
    expect(waitlistResult(409, null, { code: "CONFLICT" }).message).toMatch(/Nothing was saved/);
  });
});

import { describe, expect, it } from "vitest";
import { expiredSignOut, isSameOrigin } from "./request-guard";

const h = (init: Record<string, string>) => new Headers(init);

describe("isSameOrigin", () => {
  it("accepts a form posted from this console", () => {
    expect(isSameOrigin(h({ host: "localhost:3004", origin: "http://localhost:3004" }))).toBe(true);
    expect(
      isSameOrigin(
        h({
          host: "internal:3004",
          "x-forwarded-host": "admin.local",
          origin: "https://admin.local",
        }),
      ),
    ).toBe(true);
  });

  it("refuses another site, an opaque origin and a missing host", () => {
    expect(isSameOrigin(h({ host: "localhost:3004", origin: "https://evil.example" }))).toBe(false);
    expect(isSameOrigin(h({ host: "localhost:3004", origin: "http://localhost:3005" }))).toBe(
      false,
    );
    expect(isSameOrigin(h({ host: "localhost:3004", origin: "null" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "http://localhost:3004" }))).toBe(false);
  });

  it("without Origin, trusts only Sec-Fetch-Site: same-origin", () => {
    expect(isSameOrigin(h({ host: "localhost:3004", "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(isSameOrigin(h({ host: "localhost:3004", "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isSameOrigin(h({ host: "localhost:3004" }))).toBe(false);
  });
});

describe("expiredSignOut", () => {
  it("clears the session only when the API refuses the saved token", () => {
    expect(expiredSignOut("tok", { ok: false, error: { reason: "unauthorized" } })).toBe("clear");
  });

  it("keeps a token the API still accepts, or cannot check", () => {
    expect(expiredSignOut("tok", { ok: true })).toBe("keep");
    expect(expiredSignOut("tok", { ok: false, error: { reason: "unreachable" } })).toBe("keep");
    expect(expiredSignOut("tok", null)).toBe("keep");
  });

  it("has nothing to clear without a token", () => {
    expect(expiredSignOut(undefined, null)).toBe("no-session");
    expect(expiredSignOut("", null)).toBe("no-session");
  });
});

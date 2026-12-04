import { describe, expect, it } from "vitest";
import { parseLockId, parseQuoteRequest } from "./request";

const good = {
  notUsPerson: true,
  account: "0x73cd7afa66062a63419ebbdc116db9bc981c9d0e",
  symbol: "AAPL",
  side: "buy",
  usdcNotional: "1000000000",
  days: 90,
};

describe("parseQuoteRequest", () => {
  it("accepts a complete request and checksums the address", () => {
    const r = parseQuoteRequest(good);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.account).toBe("0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E");
    expect(r.value.stock.token).toBe("tAAPL");
    expect(r.value.usdcNotional).toBe(1_000_000_000n);
  });

  it("refuses without the non-US confirmation", () => {
    const r = parseQuoteRequest({ ...good, notUsPerson: false });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/not a US person/) });
  });

  it("refuses malformed fields", () => {
    for (const bad of [
      { account: "0x123" },
      { symbol: "GME" },
      { side: "short" },
      { usdcNotional: "1.5" },
      { usdcNotional: 5 },
      { days: "30" },
      { days: 2.5 },
    ]) {
      expect(parseQuoteRequest({ ...good, ...bad }).ok).toBe(false);
    }
    expect(parseQuoteRequest(null).ok).toBe(false);
  });
});

describe("parseLockId", () => {
  it("takes a positive decimal id", () => {
    expect(parseLockId({ lockId: "12" })).toEqual({ ok: true, value: 12n });
    expect(parseLockId({ lockId: "0" }).ok).toBe(false);
    expect(parseLockId({ lockId: 12 }).ok).toBe(false);
    expect(parseLockId(undefined).ok).toBe(false);
  });
});

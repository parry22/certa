import { describe, expect, it } from "vitest";
import { parseLockId, parseQuoteRequest } from "./request";

const good = {
  notUsPerson: true,
  account: "0x73cd7afa66062a63419ebbdc116db9bc981c9d0e",
  symbol: "aapl",
  product: "forward",
  direction: "long",
  shares: "10",
  date: "2027-03-19",
};

describe("parseQuoteRequest", () => {
  it("accepts a forward, checksums the address and matures at the close", () => {
    const r = parseQuoteRequest(good);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.account).toBe("0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E");
    expect(r.value.stock.symbol).toBe("AAPL");
    expect(r.value.shares).toBe(1_000_000_000n);
    expect(new Date(r.value.maturity * 1000).toISOString()).toBe("2027-03-19T20:00:00.000Z");
  });

  it("schedules an earnings lock across the release", () => {
    const r = parseQuoteRequest({ ...good, product: "earnings", date: "2027-01-28" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.eventTime).toBeLessThan(r.value.maturity);
  });

  it("defaults a collar to 10% protection", () => {
    const r = parseQuoteRequest({ ...good, product: "collar" });
    expect(r.ok && r.value.protection).toBe(0.1);
  });

  it("refuses without the non-US confirmation", () => {
    const r = parseQuoteRequest({ ...good, notUsPerson: false });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/not a US person/) });
  });

  it("refuses malformed fields", () => {
    for (const bad of [
      { account: "0x123" },
      { symbol: "GME" },
      { direction: "up" },
      { product: "swap" },
      { shares: "-1" },
      { shares: 5 },
      { date: "2026-12-05" },
      { date: 20270319 },
      { protection: "10%" },
    ]) {
      expect(parseQuoteRequest({ ...good, ...bad }).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("parseLockId", () => {
  it("accepts decimal ids only", () => {
    expect(parseLockId({ lockId: "12" })).toEqual({ ok: true, value: 12n });
    expect(parseLockId({ lockId: "0" }).ok).toBe(false);
    expect(parseLockId({ lockId: 12 }).ok).toBe(false);
  });
});

import { WeaveOSError } from "@weaveos/sdk";
import { describe, expect, it } from "vitest";
import { explainError } from "../lib/errors";
import { ALL_EVENT_TYPES_LISTED, EVENT_TYPES, isEventType } from "../lib/events";
import { isAddress, parseCountry, parseOrigin, parseReference, parseTtl } from "../lib/validate";

describe("explainError", () => {
  it("keeps the API's code and message and adds what to do", () => {
    const e = explainError(
      new WeaveOSError({
        status: 410,
        code: "QUOTE_EXPIRED",
        message: "The quote expired. Get a new quote.",
        field: "quoteId",
        requestId: "req_1",
      }),
    );
    expect(e).toMatchObject({
      code: "QUOTE_EXPIRED",
      title: "Quote expired",
      message: "The quote expired. Get a new quote.",
      field: "quoteId",
      requestId: "req_1",
    });
    expect(e.hint).toMatch(/30 seconds/);
    expect(e.docsUrl).toMatch(/\/errors#quote_expired$/);
  });
  it("has no docs link for the SDK's own codes", () => {
    const e = explainError(new WeaveOSError({ status: 0, code: "NETWORK_ERROR", message: "down" }));
    expect(e.title).toBe("Cannot reach the API");
    expect(e.docsUrl).toBeNull();
  });
  it("explains PRICE_MOVED and the new PARTNER_NOT_ACTIVE", () => {
    const moved = explainError(
      new WeaveOSError({
        status: 422,
        code: "PRICE_MOVED",
        message: "The early exit now costs more.",
        field: "maxCost",
        detail: { cost: "1250000", maxCost: "1200000" },
      }),
    );
    expect(moved).toMatchObject({ title: "Exit price moved", field: "maxCost" });
    expect(moved.hint).toMatch(/nothing was signed/);
    expect(moved.docsUrl).toMatch(/\/errors#price_moved$/);
    const partner = explainError(
      new WeaveOSError({ status: 422, code: "PARTNER_NOT_ACTIVE", message: "Not active." }),
    );
    expect(partner.hint).toMatch(/FeeRouter/);
    expect(partner.hint).toMatch(/in any mode/);
    expect(partner.hint).not.toMatch(/live mode/);
  });
  it("handles unknown codes and plain errors", () => {
    expect(
      explainError(new WeaveOSError({ status: 418, code: "NEW_CODE", message: "m" })).title,
    ).toBe("Request refused");
    expect(explainError(new Error("boom"))).toMatchObject({ code: "UNEXPECTED", message: "boom" });
    expect(explainError("x").code).toBe("UNEXPECTED");
  });
});

describe("events", () => {
  it("lists every event type in the spec once", () => {
    expect(ALL_EVENT_TYPES_LISTED).toBe(true);
    expect(new Set(EVENT_TYPES.map((e) => e.type)).size).toBe(EVENT_TYPES.length);
    expect(isEventType("lock.created")).toBe(true);
    expect(isEventType("lock.exploded")).toBe(false);
  });
});

describe("validate", () => {
  it("accepts origins only, without paths", () => {
    expect(parseOrigin("https://shop.example.com/")).toEqual({
      ok: true,
      origin: "https://shop.example.com",
    });
    expect(parseOrigin("http://localhost:3000").ok).toBe(true);
    expect(parseOrigin("https://shop.example.com/checkout").ok).toBe(false);
    expect(parseOrigin("javascript:alert(1)").ok).toBe(false);
  });
  it("upper-cases country codes", () => {
    expect(parseCountry("de")).toEqual({ ok: true, country: "DE" });
    expect(parseCountry("DEU").ok).toBe(false);
  });
  it("bounds token lifetimes", () => {
    expect(parseTtl("")).toEqual({ ok: true, seconds: 900 });
    expect(parseTtl("59").ok).toBe(false);
    expect(parseTtl("3600")).toEqual({ ok: true, seconds: 3600 });
  });
  it("checks addresses", () => {
    expect(isAddress(`0x${"a".repeat(40)}`)).toBe(true);
    expect(isAddress("0x123")).toBe(false);
  });
});

describe("parseReference", () => {
  it("trims, and treats empty as no reference", () => {
    expect(parseReference("  Payroll Jan 2027 ")).toEqual({
      ok: true,
      reference: "Payroll Jan 2027",
    });
    expect(parseReference(" ")).toEqual({ ok: true, reference: null });
  });
  it("counts characters, not UTF-16 units", () => {
    expect(parseReference("€".repeat(100)).ok).toBe(true);
    expect(parseReference("💶".repeat(100)).ok).toBe(true);
    expect(parseReference("x".repeat(101)).ok).toBe(false);
  });
  it("refuses control characters", () => {
    expect(parseReference("a\u0007b").ok).toBe(false);
    expect(parseReference("two\nlines").ok).toBe(false);
    expect(parseReference("tab\tinside").ok).toBe(false);
  });
});

import { CertaError } from "@certa/sdk";
import { describe, expect, it } from "vitest";
import { explainError } from "../lib/errors";
import { ALL_EVENT_TYPES_LISTED, EVENT_TYPES, isEventType } from "../lib/events";
import { isAddress, parseCountry, parseOrigin, parseTtl } from "../lib/validate";

describe("explainError", () => {
  it("keeps the API's code and message and adds what to do", () => {
    const e = explainError(
      new CertaError({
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
    const e = explainError(new CertaError({ status: 0, code: "NETWORK_ERROR", message: "down" }));
    expect(e.title).toBe("Cannot reach the API");
    expect(e.docsUrl).toBeNull();
  });
  it("handles unknown codes and plain errors", () => {
    expect(
      explainError(new CertaError({ status: 418, code: "NEW_CODE", message: "m" })).title,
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

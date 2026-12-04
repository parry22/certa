import { describe, expect, it } from "vitest";
import { companyNameFromEmail, countryFromHeaders } from "../lib/onboarding";

const headers = (h: Record<string, string>) => ({ get: (k: string) => h[k] ?? null });

describe("first sign-in defaults", () => {
  it("names the company from a work domain", () => {
    expect(companyNameFromEmail("ana@acme-labs.io")).toBe("Acme Labs");
  });
  it("names it after the person on a personal mail domain", () => {
    expect(companyNameFromEmail("ana.lee+fx@gmail.com")).toBe("Ana Lee");
  });
  it("never returns an empty name", () => {
    expect(companyNameFromEmail("@")).toBe("My company");
  });
  it("takes the visitor's country when offered, else the US", () => {
    expect(countryFromHeaders(headers({ "x-vercel-ip-country": "de" }))).toBe("DE");
    expect(countryFromHeaders(headers({ "x-vercel-ip-country": "BR" }))).toBe("US");
    expect(countryFromHeaders(headers({}))).toBe("US");
  });
});

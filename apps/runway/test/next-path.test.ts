import { describe, expect, it } from "vitest";
import { nextFromQuery, safeNext } from "../lib/next-path";

describe("safeNext", () => {
  it("keeps paths on this app with their query", () => {
    expect(safeNext("/ok?x=1")).toBe("/ok?x=1");
    expect(safeNext("/locks/abc#exit")).toBe("/locks/abc#exit");
  });

  it("refuses every way out to another origin", () => {
    for (const next of [
      "/%09/evil.com",
      "/\t/evil.com",
      "//evil.com",
      "/\\evil.com",
      "https://evil.com",
      "/.//evil.com",
      "/%5Cevil.com",
      "/\u0000/evil.com",
      "evil.com",
      "",
    ]) {
      expect(safeNext(next), JSON.stringify(next)).toBe("/locks");
    }
  });

  it("never sends a signed-in user back to sign-in, and handles missing values", () => {
    expect(safeNext("/sign-in?next=/locks")).toBe("/locks");
    expect(safeNext(null)).toBe("/locks");
    expect(safeNext(undefined)).toBe("/locks");
    expect(safeNext("/%E0%A4%A")).toBe("/locks");
  });
});

describe("nextFromQuery", () => {
  it("gives the sign-in page a checked path for every use, never the raw value", () => {
    // The sign-up answer's link once took the raw value after a "one leading slash" test.
    expect(nextFromQuery("/\\evil.com")).toBe("/locks");
    expect(nextFromQuery("/%5C%5Cevil.com")).toBe("/locks");
    expect(nextFromQuery("/new?amount=100")).toBe("/new?amount=100");
    expect(nextFromQuery(["/a", "/b"])).toBe("/locks");
    expect(nextFromQuery(undefined)).toBe("/locks");
  });
});

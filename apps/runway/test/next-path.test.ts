import { describe, expect, it } from "vitest";
import { safeNext } from "../lib/next-path";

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

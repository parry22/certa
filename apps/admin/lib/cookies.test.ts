import { describe, expect, it } from "vitest";
import { safeNext } from "./cookies";

describe("safeNext", () => {
  it("keeps paths on this console with their query", () => {
    expect(safeNext("/ok?x=1")).toBe("/ok?x=1");
    expect(safeNext("/interest?page=2")).toBe("/interest?page=2");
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
      "evil.com",
    ]) {
      expect(safeNext(next), JSON.stringify(next)).toBe("/");
    }
  });

  it("never loops back to sign-in or sign-out, and ignores non-strings", () => {
    expect(safeNext("/sign-in")).toBe("/");
    expect(safeNext("/sign-out?reason=x")).toBe("/");
    expect(safeNext(null)).toBe("/");
    expect(safeNext(42)).toBe("/");
  });
});

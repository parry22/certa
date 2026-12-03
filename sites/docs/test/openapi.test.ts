/** The docs' own spec validator: patterns compile as JSON Schema means them (Unicode). */
import { describe, expect, it } from "vitest";
import { loadSpec, patternRegExp, specPatterns, validate } from "./openapi";

const spec = loadSpec();

describe("spec patterns", () => {
  const patterns = specPatterns(spec);

  it("finds the spec's patterns", () => {
    expect(patterns.length).toBeGreaterThan(5);
    expect(patterns.map((p) => p.at)).toContain("#/components/schemas/LockReference");
  });

  it("compiles every pattern with the u flag", () => {
    for (const { at, pattern } of patterns) {
      expect(() => patternRegExp(pattern), at).not.toThrow();
    }
  });
});

describe("LockReference", () => {
  const schema = { $ref: "#/components/schemas/LockReference" };
  const ok = (v: string) => validate(spec, schema, v);

  it("accepts a printable label", () => {
    expect(ok("Payroll Jan 2027")).toEqual([]);
    expect(ok("x")).toEqual([]);
    expect(ok("Facture n° 42 · €")).toEqual([]);
  });

  it("refuses leading spaces and control characters", () => {
    expect(ok(" x")).not.toEqual([]);
    expect(ok("x ")).not.toEqual([]);
    expect(ok("a\u0007b")).not.toEqual([]);
    expect(ok("a\nb")).not.toEqual([]);
    expect(ok("")).not.toEqual([]);
  });

  it("counts characters, not UTF-16 units, against maxLength", () => {
    expect(ok("💶".repeat(100))).toEqual([]);
    expect(ok("x".repeat(101))).not.toEqual([]);
  });
});

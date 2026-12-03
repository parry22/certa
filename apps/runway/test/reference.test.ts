import { describe, expect, it } from "vitest";
import { MAX_REFERENCE_LENGTH, checkReference } from "../lib/reference";

describe("checkReference", () => {
  it("trims, and treats empty as no reference", () => {
    expect(checkReference(" Payroll Jan 2027 ")).toEqual({
      ok: true,
      reference: "Payroll Jan 2027",
    });
    expect(checkReference("")).toEqual({ ok: true, reference: undefined });
    expect(checkReference(" \n\t ")).toEqual({ ok: true, reference: undefined });
    expect(checkReference(undefined)).toEqual({ ok: true, reference: undefined });
  });

  it("accepts any printable text up to 100 characters", () => {
    expect(checkReference("x")).toEqual({ ok: true, reference: "x" });
    expect(checkReference("Facture n° 42 · €")).toMatchObject({ ok: true });
    // 100 emoji: 200 UTF-16 units, but 100 characters as JSON Schema counts them.
    expect(checkReference("💶".repeat(MAX_REFERENCE_LENGTH))).toMatchObject({ ok: true });
  });

  it("refuses control characters, over-long text and non-strings", () => {
    expect(checkReference("a\u0007b")).toMatchObject({ ok: false });
    expect(checkReference("line\nbreak")).toMatchObject({ ok: false });
    expect(checkReference("a\u0085b")).toMatchObject({ ok: false });
    expect(checkReference("x".repeat(MAX_REFERENCE_LENGTH + 1))).toMatchObject({ ok: false });
    expect(checkReference(42)).toMatchObject({ ok: false });
  });
});

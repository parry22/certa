import { describe, expect, it } from "vitest";
import { WeaveOSError } from "@weaveos/sdk";
import { isAmount, movedCost } from "../lib/exit";
import { toUserError } from "../lib/errors";

const moved = (detail?: Record<string, unknown>) =>
  new WeaveOSError({
    status: 422,
    code: "PRICE_MOVED",
    message: "The early exit now costs more than your maxCost.",
    field: "maxCost",
    ...(detail ? { detail } : {}),
  });

describe("movedCost", () => {
  it("reads the new cost from a PRICE_MOVED refusal", () => {
    expect(movedCost(moved({ cost: "1250000", maxCost: "1200000" }))).toBe("1250000");
  });

  it("is null for other errors or a malformed detail", () => {
    expect(movedCost(moved())).toBeNull();
    expect(movedCost(moved({ cost: "-1" }))).toBeNull();
    expect(movedCost(moved({ cost: 1250000 }))).toBeNull();
    expect(
      movedCost(new WeaveOSError({ status: 409, code: "WRONG_STATE", message: "Settled." })),
    ).toBeNull();
    expect(movedCost(new Error("boom"))).toBeNull();
  });
});

describe("isAmount", () => {
  it("matches the spec's Amount", () => {
    expect(isAmount("0")).toBe(true);
    expect(isAmount("1200000")).toBe(true);
    for (const bad of ["", "01", "1.5", "-1", " 1", 12]) expect(isAmount(bad)).toBe(false);
  });
});

describe("error words", () => {
  it("explains PRICE_MOVED and PARTNER_NOT_ACTIVE", () => {
    expect(toUserError(moved()).title).toBe("The exit price moved");
    const p = toUserError(
      new WeaveOSError({ status: 422, code: "PARTNER_NOT_ACTIVE", message: "Not active." }),
    );
    expect(p.title).toMatch(/payout address/);
    expect(p.hint).toMatch(/FeeRouter/);
  });
});

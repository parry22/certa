import { describe, expect, it } from "vitest";
import { describeMismatch } from "./mismatch";
import type { Mismatch } from "./types";

const m = (kind: string, field: string, subject = "s", expected = "1", actual = "2"): Mismatch => ({
  kind,
  subject,
  field,
  expected,
  actual,
});

// Which side each value comes from, as packages/hedging/src/reconcile.ts writes them.
describe("describeMismatch", () => {
  it("reads every lock field the reconciler compares, with its unit", () => {
    const units: Record<string, string | null> = {
      usdcNotional: "USDC",
      eurcAmount: "EURC",
      reserve: "USDC",
      deposit: "USDC",
      rate: null,
      maturity: null,
      customer: null,
      receiver: null,
      status: null,
    };
    for (const [field, unit] of Object.entries(units)) {
      const v = describeMismatch(m("chain_vs_db", field));
      expect(v.check, field).toBe("Lock differs");
      expect([v.expectedFrom, v.actualFrom], field).toEqual(["Chain", "Database"]);
      expect(v.unit, field).toBe(unit);
    }
  });

  it("tells a lock missing in the database from one missing on-chain", () => {
    expect(describeMismatch(m("chain_vs_db", "lock", "k", "present", "missing")).check).toBe(
      "Lock missing in database",
    );
    expect(describeMismatch(m("chain_vs_db", "lock", "k", "missing", "present")).check).toBe(
      "Lock missing on-chain",
    );
  });

  it("names both sides of the exposure, escrow and pool checks", () => {
    const sides = (x: Mismatch) => {
      const v = describeMismatch(x);
      return [v.expectedFrom, v.actualFrom, v.unit];
    };
    expect(sides(m("exposure", "customerExposure"))).toEqual([
      "Chain (active locks)",
      "Chain (RiskManager)",
      "USDC",
    ]);
    expect(sides(m("exposure", "customer active notional"))).toEqual(["Chain", "Database", "USDC"]);
    expect(sides(m("exposure", "netExposure", "USDC/EURC"))).toEqual([
      "Chain (RiskManager)",
      "Database (active locks)",
      "USDC",
    ]);
    expect(sides(m("escrow", "totalHeld", "CollateralEscrow"))).toEqual([
      "Chain (active locks)",
      "Chain (CollateralEscrow)",
      "USDC",
    ]);
    expect(sides(m("pool_reserve", "reservedAssets", "CertaPool"))).toEqual([
      "Chain (active locks)",
      "Chain (pool contract)",
      "USDC",
    ]);
    expect(sides(m("pool_reserve", "active reserves", "mirror"))).toEqual([
      "Chain",
      "Database",
      "USDC",
    ]);
    expect(sides(m("venue_vs_fills", "position", "mock-a USDC/EURC"))).toEqual([
      "Database (our fills)",
      "Venue",
      "USDC",
    ]);
  });

  it("shows an unknown check as is, without guessing a unit", () => {
    const v = describeMismatch(m("new_check", "deposit"));
    expect(v.check).toBe("new_check");
    expect(v.unit).toBeNull();
  });
});

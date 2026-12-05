import type { AssetCode } from "@certa/money";
import type { Mismatch } from "./types";

/**
 * What a mismatch means, in words. The reconciler (packages/hedging/src/reconcile.ts) stores
 * `expected` and `actual`; which system each side comes from depends on the check:
 *
 *   chain_vs_db     expected = the chain,                  actual = the database
 *   exposure        per pair:     expected = RiskManager on-chain, actual = the database's active locks
 *                   per customer: expected = the active locks on-chain,
 *                                 actual = RiskManager.customerExposure (field customerExposure)
 *                                 or the database's active locks (customer active notional)
 *   escrow          expected = active locks' deposits on-chain, actual = CollateralEscrow.totalHeld
 *   pool_reserve    CertaPool: expected = active locks on-chain, actual = CertaPool.reservedAssets
 *                   mirror:    expected = the chain,       actual = the database
 *   venue_vs_fills  expected = our recorded fills,         actual = the venue's position
 */
export interface MismatchView {
  check: string;
  explain: string;
  expectedFrom: string;
  actualFrom: string;
  /** The asset of both values when they are minor-unit amounts. */
  unit: AssetCode | null;
}

const USDC_FIELDS = new Set([
  "usdcNotional",
  "reserve",
  "netExposure",
  "reservedAssets",
  "active reserves",
  "position",
  "deposit",
  "customerExposure",
  "customer active notional",
  "totalHeld",
]);

function unitOf(field: string): AssetCode | null {
  if (field === "eurcAmount") return "EURC";
  return USDC_FIELDS.has(field) ? "USDC" : null;
}

export function describeMismatch(m: Mismatch): MismatchView {
  const unit = unitOf(m.field);
  switch (m.kind) {
    case "chain_vs_db":
      if (m.field === "lock" && m.expected === "present") {
        return {
          check: "Lock missing in database",
          explain: "The chain has this lock; the database has no record of it (a missed event).",
          expectedFrom: "Chain",
          actualFrom: "Database",
          unit: null,
        };
      }
      if (m.field === "lock") {
        return {
          check: "Lock missing on-chain",
          explain:
            "The database has a lock the chain does not know (an invented or reorged event).",
          expectedFrom: "Chain",
          actualFrom: "Database",
          unit: null,
        };
      }
      return {
        check: "Lock differs",
        explain: `The lock's ${m.field} on-chain is not what the database recorded.`,
        expectedFrom: "Chain",
        actualFrom: "Database",
        unit,
      };
    case "exposure":
      if (m.field === "customerExposure") {
        return {
          check: "Customer exposure",
          explain:
            "RiskManager's exposure for this customer vs the sum of their active locks on-chain.",
          expectedFrom: "Chain (active locks)",
          actualFrom: "Chain (RiskManager)",
          unit,
        };
      }
      if (m.field === "customer active notional") {
        return {
          check: "Customer exposure",
          explain: "This customer's active locks in the database vs on-chain.",
          expectedFrom: "Chain",
          actualFrom: "Database",
          unit,
        };
      }
      return {
        check: "Net exposure",
        explain: "RiskManager's net exposure on-chain vs the net of active locks in the database.",
        expectedFrom: "Chain (RiskManager)",
        actualFrom: "Database (active locks)",
        unit,
      };
    case "escrow":
      return {
        check: "Escrow deposits",
        explain:
          "CollateralEscrow's total held vs the sum of active locks' deposits, both on-chain.",
        expectedFrom: "Chain (active locks)",
        actualFrom: "Chain (CollateralEscrow)",
        unit,
      };
    case "pool_reserve":
      return m.subject === "CertaPool"
        ? {
            check: "Pool reserves",
            explain:
              "The pool contract's reserved assets vs the sum of active locks' reserves, both on-chain.",
            expectedFrom: "Chain (active locks)",
            actualFrom: "Chain (pool contract)",
            unit,
          }
        : {
            check: "Pool reserves",
            explain: "Active locks' reserves in the database vs on-chain.",
            expectedFrom: "Chain",
            actualFrom: "Database",
            unit,
          };
    case "venue_vs_fills":
      return {
        check: "Venue position",
        explain: "The venue's position vs the sum of the fills we recorded.",
        expectedFrom: "Database (our fills)",
        actualFrom: "Venue",
        unit,
      };
    default:
      return {
        check: m.kind,
        explain: "A check this console does not know yet.",
        expectedFrom: "Expected",
        actualFrom: "Found",
        unit: null,
      };
  }
}

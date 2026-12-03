/**
 * The engine's hand-written ABIs must match the compiled contracts, or the indexer silently
 * skips events and the readers decode garbage. Needs `contracts/out` (any `arc-forge build`);
 * skips without it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  toEventSelector,
  toFunctionSelector,
  type Abi,
  type AbiEvent,
  type AbiFunction,
} from "viem";
import {
  ERC20_ABI,
  ESCROW_EVENTS,
  FEE_ROUTER_EVENTS,
  HEDGE_VAULT_ABI,
  HEDGE_VAULT_EVENTS,
  LOCK_MANAGER_ABI,
  LOCK_MANAGER_EVENTS,
  POOL_ABI,
  POOL_EVENTS,
  RISK_MANAGER_ABI,
  ORACLE_ADAPTER_ABI,
  ORACLE_ADAPTER_EVENTS,
  RISK_MANAGER_EVENTS,
  SETTLEMENT_EVENTS,
} from "./chain.js";
import { STREAM_ABIS } from "./indexer.js";

const OUT = join(import.meta.dirname, "../../../contracts/out");

function compiled(contract: string): Abi {
  return JSON.parse(readFileSync(join(OUT, `${contract}.sol`, `${contract}.json`), "utf8")).abi;
}

const selectors = (abi: Abi, type: "event" | "function") =>
  new Set(
    abi
      .filter((i) => i.type === type)
      .map((i) =>
        type === "event" ? toEventSelector(i as AbiEvent) : toFunctionSelector(i as AbiFunction),
      ),
  );

/** Events only the sandbox deployment's SandboxLockManager emits. */
const SANDBOX_ONLY_EVENTS = new Set(["MaturityAdvanced"]);
const PRODUCTION_LOCK_MANAGER_EVENTS = LOCK_MANAGER_EVENTS.filter(
  (i) => !(i.type === "event" && SANDBOX_ONLY_EVENTS.has(i.name)),
) as Abi;

const CASES: Array<[string, Abi, "event" | "function"]> = [
  ["LockManager", PRODUCTION_LOCK_MANAGER_EVENTS, "event"],
  // SandboxLockManager inherits LockManager, so it declares every event the indexer reads.
  ["SandboxLockManager", LOCK_MANAGER_EVENTS, "event"],
  ["LockManager", LOCK_MANAGER_ABI, "function"],
  ["Settlement", SETTLEMENT_EVENTS, "event"],
  ["RiskManager", RISK_MANAGER_EVENTS, "event"],
  ["RiskManager", RISK_MANAGER_ABI, "function"],
  ["CertaPool", POOL_EVENTS, "event"],
  ["CertaPool", POOL_ABI, "function"],
  ["HedgeVault", HEDGE_VAULT_EVENTS, "event"],
  ["HedgeVault", HEDGE_VAULT_ABI, "function"],
  ["IERC20", ERC20_ABI, "function"],
  ["FeeRouter", FEE_ROUTER_EVENTS, "event"],
  ["CollateralEscrow", ESCROW_EVENTS, "event"],
  ["OracleAdapter", ORACLE_ADAPTER_EVENTS, "event"],
  ["OracleAdapter", ORACLE_ADAPTER_ABI, "function"],
];

describe.skipIf(!existsSync(OUT))("engine ABIs match the compiled contracts", () => {
  it.each(CASES)("%s %s", (contract, ours, type) => {
    const real = selectors(compiled(contract), type);
    for (const sel of selectors(ours, type)) expect(real, `${contract} ${sel}`).toContain(sel);
  });

  // Every contract the indexer streams, so a new stream is checked as soon as it is added.
  it.each(Object.keys(STREAM_ABIS))(
    "%s: every event the contract declares is recorded",
    (contract) => {
      const ours = selectors(STREAM_ABIS[contract]!, "event");
      // Role, ERC-20 share transfer and approval events are deliberately not recorded.
      const skip = new Set(
        ["RoleAdminChanged", "RoleGranted", "RoleRevoked", "Transfer", "Approval"].flatMap((n) =>
          compiled(contract)
            .filter((i) => i.type === "event" && i.name === n)
            .map((i) => toEventSelector(i as AbiEvent)),
        ),
      );
      const missing = compiled(contract)
        .filter((i) => i.type === "event")
        .filter((i) => !skip.has(toEventSelector(i as AbiEvent)))
        .filter((i) => !ours.has(toEventSelector(i as AbiEvent)))
        .map((i) => (i as AbiEvent).name);
      expect(missing).toEqual([]);
    },
  );
});

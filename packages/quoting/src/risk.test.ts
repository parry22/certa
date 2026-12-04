import { describe, expect, it } from "vitest";
import { breach, poolCapacity } from "./risk.js";

describe("pool utilisation", () => {
  it("gives the largest notional the pool can still back", () => {
    // The hosted pool on 2026-12-05: 40.33 USDC, 2.41 reserved, a 60% cap, 10% reserved per lock.
    expect(poolCapacity(40_333_854n, 2_410_128n, 6000n, 1000n)).toBe(217_901_840n);
    expect(poolCapacity(100n, 60n, 6000n, 1000n)).toBe(0n);
    expect(poolCapacity(100n, 70n, 6000n, 1000n)).toBe(0n);
  });

  it("names that amount instead of only asking for a smaller one", () => {
    expect(breach("POOL_UTILISATION", 0n, 6000n, 217_901_840n).message).toBe(
      "The pool can back up to $217 right now. Lock that amount or less.",
    );
    expect(breach("POOL_UTILISATION", 0n, 6000n, 0n).message).toBe(
      "The pool backing locks is full right now. Try again once open locks settle.",
    );
    expect(breach("POOL_UTILISATION").message).toMatch(/utilisation limit/);
  });
});

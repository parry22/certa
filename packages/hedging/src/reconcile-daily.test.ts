import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dailyReconciliation } from "./reconcile.js";
import type { ReconciliationRecord } from "./stores.js";

const record = (ok: boolean) =>
  ({
    id: "run-1",
    ok,
    mismatches: ok ? [] : [{ kind: "chain_vs_db" }],
    checked: { locks: 1, pairs: 1, venues: 0 },
  }) as unknown as ReconciliationRecord;

describe("dailyReconciliation", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs once after each UTC midnight, not at start", async () => {
    vi.setSystemTime(new Date("2026-12-03T23:58:00Z"));
    const run = vi.fn(async () => record(true));
    const log = { info: vi.fn(), error: vi.fn() };
    const daily = dailyReconciliation({ run }, log);

    await vi.advanceTimersByTimeAsync(60_000); // 23:59, same day
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000); // 00:00, next day
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000); // still the same day
    expect(run).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ run: "run-1", mismatches: 0 }),
      "reconciliation",
    );
    daily.stop();
  });

  it("logs a failed run and still runs on demand", async () => {
    vi.setSystemTime(new Date("2026-12-03T23:59:30Z"));
    const run = vi
      .fn<() => Promise<ReconciliationRecord>>()
      .mockRejectedValueOnce(new Error("rpc down"))
      .mockResolvedValue(record(false));
    const log = { info: vi.fn(), error: vi.fn() };
    const daily = dailyReconciliation({ run }, log);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "reconciliation failed",
    );
    await expect(daily.run()).resolves.toEqual({ id: "run-1", ok: false, mismatches: 1 });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ mismatches: 1 }),
      "reconciliation",
    );
    daily.stop();
  });
});

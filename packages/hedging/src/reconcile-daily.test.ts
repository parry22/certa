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

  it("catches up at the first check when today has no run yet (down across midnight)", async () => {
    vi.setSystemTime(new Date("2026-12-04T09:00:00Z"));
    const run = vi.fn(async () => record(true));
    const log = { info: vi.fn(), error: vi.fn() };
    const daily = dailyReconciliation({ run }, log, {
      lastRunAt: async () => new Date("2026-12-03T00:01:00Z"),
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    daily.stop();
  });

  it("does not run again on a restart when today already has a run", async () => {
    vi.setSystemTime(new Date("2026-12-04T09:00:00Z"));
    const run = vi.fn(async () => record(true));
    const log = { info: vi.fn(), error: vi.fn() };
    const daily = dailyReconciliation({ run }, log, {
      lastRunAt: async () => new Date("2026-12-04T00:01:00Z"),
    });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(run).not.toHaveBeenCalled();
    daily.stop();
  });

  it("retries a pause a run could not send, every check, until it goes through", async () => {
    vi.setSystemTime(new Date("2026-12-04T09:00:00Z"));
    const retryPause = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("rpc down"))
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    const log = { info: vi.fn(), error: vi.fn() };
    const daily = dailyReconciliation({ run: vi.fn(async () => record(true)), retryPause }, log);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(retryPause).toHaveBeenCalledTimes(3);
    expect(log.error).toHaveBeenCalledWith({}, "reconciliation pause sent on retry");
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

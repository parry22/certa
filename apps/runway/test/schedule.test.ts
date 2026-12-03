import { describe, expect, it } from "vitest";
import {
  MAX_ROWS,
  ScheduleError,
  daysInMonth,
  deriveLockKey,
  generateMonthly,
  isUnknownOutcomeCode,
  parseUsdcAmount,
  retryPlan,
  rowReference,
  scheduleTotals,
  validateRows,
  type QuotedLeg,
  type ScheduleRow,
} from "../lib/schedule";

const key = (i: number) => `k${i}`;

describe("generateMonthly", () => {
  it("makes one row per month, the first after today", () => {
    const rows = generateMonthly(
      { today: "2026-12-03", day: 25, months: 3, amount: "45,000", hour: 9, label: "Payroll" },
      key,
    );
    expect(rows.map((r) => r.date)).toEqual(["2026-12-25", "2027-01-25", "2027-02-25"]);
    expect(rows[0]).toEqual({
      key: "k0",
      date: "2026-12-25",
      hour: 9,
      amount: "45,000",
      label: "Payroll · Dec 2026",
    });
    expect(rows[2]!.label).toBe("Payroll · Feb 2027");
  });

  it("starts next month when the day has passed or is today", () => {
    const rows = generateMonthly(
      { today: "2026-12-03", day: 3, months: 2, amount: "1", hour: 0, label: "" },
      key,
    );
    expect(rows.map((r) => r.date)).toEqual(["2027-01-03", "2027-02-03"]);
    expect(rows[0]!.label).toBe("Payment · Jan 2027");
  });

  it("uses the last day of shorter months, including leap years", () => {
    const rows = generateMonthly(
      { today: "2027-12-31", day: 31, months: 4, amount: "10", hour: 12, label: "Loan" },
      key,
    );
    expect(rows.map((r) => r.date)).toEqual([
      "2028-01-31",
      "2028-02-29",
      "2028-03-31",
      "2028-04-30",
    ]);
    expect(daysInMonth(2027, 2)).toBe(28);
  });

  it("refuses bad plans", () => {
    const plan = { today: "2026-12-03", day: 1, months: 1, amount: "1", hour: 9, label: "" };
    expect(() => generateMonthly({ ...plan, day: 32 }, key)).toThrow(ScheduleError);
    expect(() => generateMonthly({ ...plan, months: MAX_ROWS + 1 }, key)).toThrow(ScheduleError);
    expect(() => generateMonthly({ ...plan, hour: 24 }, key)).toThrow(ScheduleError);
    expect(() => generateMonthly({ ...plan, amount: "abc" }, key)).toThrow(ScheduleError);
    expect(() => generateMonthly({ ...plan, today: "2026-02-30" }, key)).toThrow(ScheduleError);
  });
});

describe("parseUsdcAmount", () => {
  it("parses to exact minor units", () => {
    expect(parseUsdcAmount("45,000")).toBe(45_000_000_000n);
    expect(parseUsdcAmount(" 0.000001 ")).toBe(1n);
    expect(parseUsdcAmount("1200.50")).toBe(1_200_500_000n);
  });
  it("refuses zero, negatives, excess precision and text", () => {
    for (const bad of ["0", "-5", "1.0000001", "ten", ""]) {
      expect(() => parseUsdcAmount(bad)).toThrow(ScheduleError);
    }
  });
});

describe("validateRows", () => {
  const now = Date.UTC(2026, 11, 3, 10);
  const limits = {
    maxPerLockMinor: 100_000_000_000n,
    minTenorSeconds: 3600,
    maxTenorSeconds: 365 * 86_400,
    nowMs: now,
    toEpochMs: (date: string, hour: number) =>
      Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00Z`),
  };
  const row = (p: Partial<ScheduleRow>): ScheduleRow => ({
    key: "r",
    date: "2027-01-15",
    hour: 9,
    amount: "1000",
    label: "",
    ...p,
  });

  it("accepts good rows and names each problem", () => {
    const out = validateRows(
      [
        row({}),
        row({ amount: "100000.000001" }),
        row({ date: "2026-12-03", hour: 10 }),
        row({ date: "2028-01-01" }),
        row({ date: "nope", amount: "0" }),
      ],
      limits,
    );
    expect(out[0]).toEqual([]);
    expect(out[1]).toEqual(["Above the 100000 USDC per-lock limit."]);
    expect(out[2]![0]).toMatch(/At least 1 hour/);
    expect(out[3]![0]).toMatch(/At most 365 days/);
    expect(out[4]).toHaveLength(2);
  });

  it("checks each label against the API's reference rules", () => {
    const out = validateRows(
      [
        row({ label: "  Payroll · Jan 2027  " }),
        row({ label: "x".repeat(101) }),
        row({ label: "a\u0007b" }),
        row({ label: "   " }),
      ],
      limits,
    );
    expect(out[0]).toEqual([]);
    expect(out[1]).toEqual(["Labels are at most 100 characters."]);
    expect(out[2]![0]).toMatch(/control characters/);
    expect(out[3]).toEqual([]);
  });

  it("refuses more rows than a batch holds", () => {
    const rows = Array.from({ length: MAX_ROWS + 1 }, () => row({}));
    const out = validateRows(rows, limits);
    expect(out[MAX_ROWS]).toHaveLength(1);
    expect(out[0]).toEqual([]);
  });
});

describe("scheduleTotals", () => {
  const leg = (p: Partial<QuotedLeg>): QuotedLeg => ({
    side: "sell_base",
    usdcNotional: "10000000000",
    deliverAmount: "10000000000",
    receiveAmount: "9180000000",
    fee: "30000000",
    partnerMarkup: "0",
    deposit: "500000000",
    ...p,
  });

  it("adds every leg in bigint minor units by token", () => {
    const t = scheduleTotals([
      leg({}),
      leg({ partnerMarkup: "1000000" }),
      leg({
        side: "buy_base",
        usdcNotional: "5000000000",
        deliverAmount: "4600000000",
        receiveAmount: "5000000000",
        fee: "15000000",
        deposit: "250000000",
      }),
    ]);
    expect(t.rows).toBe(3);
    expect(t.usdcNotional).toBe(25_000_000_000n);
    expect(t.deliver).toEqual({ USDC: 20_000_000_000n, EURC: 4_600_000_000n });
    expect(t.receive).toEqual({ USDC: 5_000_000_000n, EURC: 18_360_000_000n });
    expect(t.fee).toBe(76_000_000n);
    expect(t.deposit).toBe(1_250_000_000n);
    expect(t.upfront).toBe(1_326_000_000n);
  });

  it("stays exact beyond Number's safe range", () => {
    const big = "9007199254740993"; // 2^53 + 1
    const t = scheduleTotals([leg({ usdcNotional: big }), leg({ usdcNotional: big })]);
    expect(t.usdcNotional).toBe(18014398509481986n);
  });

  it("is zero for no rows", () => {
    expect(scheduleTotals([]).upfront).toBe(0n);
  });
});

describe("deriveLockKey", () => {
  const batch = "3b241101-e2bb-4255-8caf-4136c566a962";

  it("is deterministic per batch, row and generation", () => {
    expect(deriveLockKey(batch, 0)).toBe(deriveLockKey(batch, 0, 0));
    expect(deriveLockKey(batch, 2, 1)).toBe(`runway-batch-${batch}-row-2-g1`);
    const keys = new Set([
      deriveLockKey(batch, 0, 0),
      deriveLockKey(batch, 1, 0),
      deriveLockKey(batch, 0, 1),
      deriveLockKey("another-batch", 0, 0),
    ]);
    expect(keys.size).toBe(4);
  });

  it("fits the API's Idempotency-Key rules", () => {
    const k = deriveLockKey(batch, MAX_ROWS - 1, 99);
    expect(k).toMatch(/^[\x21-\x7E]{8,255}$/);
  });

  it("refuses ids that could collide or break the header", () => {
    expect(() => deriveLockKey("short", 0)).toThrow(ScheduleError);
    expect(() => deriveLockKey("has space in it", 0)).toThrow(ScheduleError);
    expect(() => deriveLockKey(batch, -1)).toThrow(ScheduleError);
    expect(() => deriveLockKey(batch, MAX_ROWS)).toThrow(ScheduleError);
    expect(() => deriveLockKey(batch, 0, 1.5)).toThrow(ScheduleError);
  });
});

describe("retryPlan", () => {
  it("resends unknown outcomes with the same key and requotes definite refusals", () => {
    const plan = retryPlan([
      { kind: "locked", lockId: "a" },
      { kind: "failed", code: "NETWORK_ERROR", unknown: true },
      { kind: "failed", code: "QUOTE_EXPIRED", unknown: false },
      { kind: "quoted" },
      { kind: "failed", code: "INTERNAL", unknown: true },
    ]);
    expect(plan).toEqual({ resend: [1, 4], requote: [2] });
  });

  it("classifies error codes", () => {
    expect(isUnknownOutcomeCode("NETWORK_ERROR")).toBe(true);
    expect(isUnknownOutcomeCode("IDEMPOTENCY_KEY_IN_USE")).toBe(true);
    expect(isUnknownOutcomeCode("QUOTE_EXPIRED")).toBe(false);
    expect(isUnknownOutcomeCode("TRANSACTION_FAILED")).toBe(false);
  });
});

describe("rowReference", () => {
  it("trims the label and leaves out an empty one", () => {
    expect(rowReference("  Payroll · Jan 2027 ")).toBe("Payroll · Jan 2027");
    expect(rowReference("   ")).toBeUndefined();
    expect(rowReference("tab\there")).toBeUndefined();
  });
});

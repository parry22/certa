import { describe, expect, it } from "vitest";
import {
  cadenceText,
  checkRuleForm,
  hedgedMinor,
  leadText,
  okStreak,
  outcomeView,
  percentText,
  percentToBps,
  ruleRequest,
  ruleSentence,
  type RuleFormInput,
} from "../lib/hedge-rule";

const limits = { minTenorSeconds: 3600, maxTenorSeconds: 365 * 86_400, quoteTtlSeconds: 30 };
const form = (over: Partial<RuleFormInput> = {}): RuleFormInput => ({
  name: "Payroll",
  payroll: "45,000",
  percent: "70",
  day: "25",
  hour: "9",
  leadDays: "30",
  ...over,
});

describe("checkRuleForm", () => {
  it("turns 'hedge 70% of my €45,000 payroll on day 25' into a monthly EURC rule", () => {
    const c = checkRuleForm(form(), limits);
    expect(c).toEqual({
      ok: true,
      draft: {
        name: "Payroll",
        amount: "45000000000",
        hedgeBps: 7000,
        dayOfMonth: 25,
        hourUtc: 9,
        tenorSeconds: 30 * 86_400,
      },
    });
    if (!c.ok) throw new Error("unreachable");
    expect(ruleRequest(c.draft, "cust-1")).toEqual({
      customerId: "cust-1",
      name: "Payroll",
      pair: "USDC/EURC",
      side: "sell_base",
      amount: "45000000000",
      amountCurrency: "EURC",
      hedgeBps: 7000,
      cadence: { type: "monthly", dayOfMonth: 25, hourUtc: 9 },
      tenorSeconds: 2_592_000,
      execution: "managed",
    });
    expect(hedgedMinor(c.draft.amount, c.draft.hedgeBps)).toBe(31_500_000_000n);
  });

  it("names an empty rule Payroll and trims the name", () => {
    const c = checkRuleForm(form({ name: "  Team pay  " }), limits);
    expect(c.ok && c.draft.name).toBe("Team pay");
    const d = checkRuleForm(form({ name: "   " }), limits);
    expect(d.ok && d.draft.name).toBe("Payroll");
  });

  it("points at the field that is wrong", () => {
    const field = (over: Partial<RuleFormInput>) => {
      const c = checkRuleForm(form(over), limits);
      return c.ok ? null : c.field;
    };
    expect(field({ payroll: "abc" })).toBe("payroll");
    expect(field({ payroll: "0" })).toBe("payroll");
    expect(field({ payroll: "1.0000001" })).toBe("payroll");
    expect(field({ percent: "0" })).toBe("percent");
    expect(field({ percent: "100.01" })).toBe("percent");
    expect(field({ percent: "70.123" })).toBe("percent");
    expect(field({ day: "0" })).toBe("day");
    expect(field({ day: "32" })).toBe("day");
    expect(field({ day: "2.5" })).toBe("day");
    expect(field({ hour: "24" })).toBe("hour");
    expect(field({ leadDays: "3" })).toBe("leadDays");
    expect(field({ name: "a".repeat(61) })).toBe("name");
    expect(field({ name: "Pay\troll" })).toBe("name");
    expect(field({})).toBeNull();
  });

  it("refuses a lead time outside the product's tenors", () => {
    const c = checkRuleForm(form({ leadDays: "90" }), { ...limits, maxTenorSeconds: 60 * 86_400 });
    expect(c).toMatchObject({ ok: false, field: "leadDays" });
  });
});

describe("percents", () => {
  it("reads and writes percents as basis points", () => {
    expect(percentToBps("70")).toBe(7000);
    expect(percentToBps("62.5")).toBe(6250);
    expect(percentToBps("0.01")).toBe(1);
    expect(percentToBps("100")).toBe(10_000);
    expect(percentToBps("101")).toBeNull();
    expect(percentToBps("-5")).toBeNull();
    expect(percentText(7000)).toBe("70%");
    expect(percentText(6250)).toBe("62.5%");
    expect(percentText(1)).toBe("0.01%");
  });
});

describe("reading rules and runs", () => {
  it("says the rule as a sentence", () => {
    expect(
      ruleSentence({
        hedgeBps: 7000,
        amount: "45000000000",
        amountCurrency: "EURC",
        cadence: { type: "monthly", dayOfMonth: 1, hourUtc: 9 },
      }),
    ).toBe("Hedge 70% of €45,000.00, monthly on the 1st at 09:00 UTC");
    expect(cadenceText({ type: "monthly", dayOfMonth: 22, hourUtc: 0 })).toBe(
      "monthly on the 22nd at 00:00 UTC",
    );
    expect(cadenceText({ type: "monthly", dayOfMonth: 13, hourUtc: 17 })).toBe(
      "monthly on the 13th at 17:00 UTC",
    );
    expect(cadenceText({ type: "weekly", dayOfWeek: 5, hourUtc: 12 })).toBe(
      "weekly on Friday at 12:00 UTC",
    );
    expect(cadenceText({ type: "minutes", everyMinutes: 1 })).toBe("every minute");
    expect(leadText(30 * 86_400)).toBe("30 days");
    expect(leadText(7200)).toBe("2 hours");
    expect(leadText(300)).toBe("5 minutes");
  });

  it("labels each outcome", () => {
    const run = (outcome: string, extra: object = {}) =>
      outcomeView({ outcome, errorCode: null, attempts: 1, lockId: null, ...extra } as never);
    expect(run("ok", { lockId: "l1" })).toEqual({ label: "Locked", tone: "positive" });
    expect(run("ok").label).toBe("Due event sent");
    expect(run("refused", { errorCode: "LIMIT_EXCEEDED" })).toEqual({
      label: "Refused",
      tone: "caution",
    });
    expect(run("refused", { errorCode: "MISSED" }).label).toBe("Missed");
    expect(run("refused", { errorCode: "RULE_PAUSED" }).label).toBe("Skipped: paused");
    expect(run("failed").tone).toBe("negative");
    expect(run("running").label).toBe("In progress");
    expect(run("running", { attempts: 2 }).label).toBe("Retrying");
  });

  it("counts locks in a row from the newest finished run", () => {
    const runs = (...o: string[]) => o.map((outcome) => ({ outcome }) as never);
    expect(okStreak(runs("ok", "ok", "ok"))).toBe(3);
    expect(okStreak(runs("running", "ok", "ok", "refused", "ok"))).toBe(2);
    expect(okStreak(runs("failed", "ok"))).toBe(0);
    expect(okStreak([])).toBe(0);
  });
});

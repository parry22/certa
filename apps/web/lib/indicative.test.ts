import { describe, expect, it } from "vitest";
import { parseMoney, parseRate } from "@certa/money";
import {
  amountBucket,
  bpsPercent,
  FALLBACK_LABEL,
  MAX_DAYS,
  MIN_DAYS,
  parseDays,
  QUICK_DAYS,
  tenorWords,
  parseUsdc,
  quoteIndicative,
  wholeUsdc,
} from "./indicative";
import { runwayNewLockHref } from "./links";
import { loadConfig } from "@certa/config";
import { riskLimitRows } from "./risk-limits";
import { siteRiskLimits, siteTerms } from "./terms";

const terms = { feeBps: 30, depositBps: 500, counterparty: "WeaveOS (testnet)" };

describe("quoteIndicative", () => {
  it("shows fee, deposit, maturity and counterparty beside the rate, in exact minor units", () => {
    const q = quoteIndicative({
      amount: parseMoney("5", "USDC"),
      rate: parseRate("0.918", "USDC", "EURC"),
      tenorSeconds: 120,
      nowMs: Date.UTC(2026, 11, 1, 12, 0, 0),
      terms,
      source: "api",
    });
    // Lock 1 on Arc testnet: 5 USDC at 0.918 → 4.59 EURC, fee 0.015, deposit 0.25.
    expect(q.receiveAmount).toBe("4590000");
    expect(q.fee).toBe("15000");
    expect(q.deposit).toBe("250000");
    expect(q.maturity).toBe("2026-12-01T12:02:00.000Z");
    expect(q.counterparty).toBe("WeaveOS (testnet)");
    expect(q.label).toBe("indicative");
  });

  it("labels the ECB fallback as such", () => {
    const q = quoteIndicative({
      amount: parseMoney("100", "USDC"),
      rate: parseRate("0.85", "USDC", "EURC"),
      tenorSeconds: 3600,
      nowMs: 0,
      terms,
      source: "ecb",
    });
    expect(q.label).toBe(FALLBACK_LABEL);
    expect(FALLBACK_LABEL).toBe("indicative, API unavailable, before forward points");
  });
});

describe("helpers", () => {
  it("parses typed amounts", () => {
    expect(parseUsdc("25,000")?.minor).toBe(25_000_000_000n);
    expect(parseUsdc("0")).toBeNull();
    expect(parseUsdc("abc")).toBeNull();
  });

  it("parses days ahead: whole days from 1 to 365, with 7/30/60 as quick picks", () => {
    expect([MIN_DAYS, MAX_DAYS]).toEqual([1, 365]);
    expect(QUICK_DAYS).toEqual([7, 30, 60]);
    expect(parseDays("1")).toBe(1);
    expect(parseDays(" 45 ")).toBe(45);
    expect(parseDays("365")).toBe(365);
    for (const bad of ["0", "366", "", "1.5", "-3", "1e2", "abc", "0030"]) {
      expect(parseDays(bad), bad).toBeNull();
    }
  });

  it("buckets amounts up to the next 5,000 USDC", () => {
    expect(amountBucket(parseMoney("1", "USDC"))).toBe(5_000_000_000n);
    expect(amountBucket(parseMoney("5000", "USDC"))).toBe(5_000_000_000n);
    expect(amountBucket(parseMoney("5000.01", "USDC"))).toBe(10_000_000_000n);
  });

  it("formats bps", () => {
    expect(bpsPercent(30)).toBe("0.30%");
    expect(bpsPercent(500)).toBe("5%");
  });

  it("links a lock to the Runway app with whole USDC and the tenor", () => {
    const href = runwayNewLockHref(wholeUsdc(parseMoney("25000.75", "USDC")), 2_592_000);
    expect(href).toMatch(/\/new\?amount=25000&tenorSeconds=2592000&side=sell_base$/);
  });

  it("reads fee, deposit and the per-lock maximum from config", () => {
    const t = siteTerms();
    expect(t.feeBps).toBe(30);
    expect(t.depositBps).toBe(500);
    expect(t.maxPerLockUsdcMinor).toBe("100000000000");
    expect(t.counterparty).toMatch(/ \(testnet\)$/);
  });

  it("words tenors from config", () => {
    expect(tenorWords(3600)).toBe("1 hour");
    expect(tenorWords(6 * 3600)).toBe("6 hours");
    expect(tenorWords(2 * 86400)).toBe("2 days");
    expect(tenorWords(365 * 86400)).toBe("365 days");
  });

  it("shows the pool's risk limits from config (/pool, /security)", () => {
    const r = loadConfig(
      {
        DATABASE_URL: "postgresql://unused.invalid/site",
        REDIS_URL: "redis://unused.invalid:6379",
      },
      { localDeploymentsFile: null },
    ).risk;
    const l = siteRiskLimits();
    expect(l.maxPerLockUsdcMinor).toBe(r.maxPerLockUsdcMinor.toString());
    expect(l.maxPerCustomerUsdcMinor).toBe(r.maxPerCustomerUsdcMinor.toString());
    expect(l.maxNetPerPairUsdcMinor).toBe(r.maxNetPerPairUsdcMinor.toString());
    expect(l.maxPoolUtilisationBps).toBe(r.maxPoolUtilisationBps);
    expect(l.poolReserveBps).toBe(r.poolReserveBps);
    expect(l.poolWithdrawNoticeDays).toBe(r.poolWithdrawNoticeDays);
    expect(riskLimitRows(l).map((row) => row.value)).toEqual([
      "100,000 USDC",
      "250,000 USDC",
      "1,000,000 USDC",
      "60%",
      "10% of notional",
      "7 days",
    ]);
  });
});

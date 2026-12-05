import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { feeCopy, heroExample } from "./site-copy";
import { siteTerms } from "./terms";

const source = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("fee and deposit copy follows config", () => {
  it("renders the configured fee and deposit (0.30% and 5% today)", () => {
    const t = siteTerms();
    const ex = heroExample(t);
    expect(ex.feePercent).toBe("0.30%");
    expect(ex.fee).toBe("$300");
    expect(ex.notional).toBe("$100,000");
    expect(ex.receive).toBe("€91,800");
    expect(ex.rate).toBe("0.918 EURC per USDC");
    expect(feeCopy(t).figure).toBe("0.30%");
    expect(feeCopy(t).comparison).toBe(
      "From 0.30%, zero settlement spread (partner markup may apply)",
    );
    expect(feeCopy(t).faqPricing).toContain("starting from 0.30%");
  });

  it("changes with the config, never stuck on a literal", () => {
    const t = { feeBps: 45, depositBps: 750, counterparty: "Acme" };
    const ex = heroExample(t);
    expect([ex.feePercent, ex.fee]).toEqual(["0.45%", "$450"]);
    expect(feeCopy(t).comparison).toBe(
      "From 0.45%, zero settlement spread (partner markup may apply)",
    );
  });

  it("pages that state the fee or deposit take it from config, not a literal", () => {
    for (const path of [
      "../components/hero-section.tsx",
      "../components/stats-faq.tsx",
      "../app/crypto-companies/page.tsx",
    ]) {
      const text = source(path);
      expect(text, path).not.toMatch(/\b0\.30%/);
      expect(text, path).not.toMatch(/\d+(–|-)\d+% deposit/);
    }
  });

  it("labels the hero's figures as an example", () => {
    const hero = source("../components/hero-section.tsx");
    expect(hero).toContain("Example");
    expect(hero).toContain("{ex.rate}");
  });
});

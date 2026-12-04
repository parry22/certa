import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { messages } from "./i18n";
import { depositLine, feeCopy, heroExample } from "./site-copy";
import { siteTerms } from "./terms";

const source = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("fee and deposit copy follows config", () => {
  it("renders the configured fee and deposit (0.30% and 5% today)", () => {
    const t = siteTerms();
    const ex = heroExample(t);
    expect(ex.feePercent).toBe("0.30%");
    expect(ex.fee).toBe("$300");
    expect(ex.depositPercent).toBe("5%");
    expect(ex.deposit).toBe("$5,000");
    expect(ex.notional).toBe("$100,000");
    expect(ex.receive).toBe("€91,800");
    expect(ex.rate).toBe("0.918 EURC per USDC");
    expect(ex.counterparty).toBe(t.counterparty);
    expect(ex.note).toMatch(/^Example figures, not a quote: a 0\.30% fee and a 5% deposit/);
    expect(depositLine(t)).toBe("5% deposit held per lock in escrow");
    expect(feeCopy(t).figure).toBe("0.30%");
    expect(feeCopy(t).comparison).toBe(
      "From 0.30%, zero settlement spread (partner markup may apply)",
    );
    expect(feeCopy(t).faqPricing).toContain("starting from 0.30%");
  });

  it("changes with the config, never stuck on a literal", () => {
    const t = { feeBps: 45, depositBps: 750, counterparty: "Acme (testnet)" };
    const ex = heroExample(t);
    expect([ex.feePercent, ex.fee, ex.depositPercent, ex.deposit]).toEqual([
      "0.45%",
      "$450",
      "7.50%",
      "$7,500",
    ]);
    expect(ex.counterparty).toBe("Acme (testnet)");
    expect(depositLine(t)).toBe("7.50% deposit held per lock in escrow");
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

  it("shows the licence placeholder (W11) in the footer and on /legal, from the messages", () => {
    const t = messages();
    expect(t.footer.licence).toBe("Licence: to be confirmed");
    expect(t.legal.licenceTitle).toBe("Licence");
    expect(t.legal.licenceBody).toBe("Licence: to be confirmed.");
    const footer = source("../components/site-footer.tsx");
    expect(footer).toContain('{ href: "/legal#licence", label: f.licence }');
    const legal = source("../app/legal/page.tsx");
    expect(legal).toContain('id: "licence"');
    expect(legal).toContain("messages().legal.licenceTitle");
    expect(legal).toContain("messages().legal.licenceBody");
    // Every block of /legal, the licence included, carries the "for counsel" marker.
    expect(legal).toMatch(/\.map\(\(s\) => \([\s\S]*<DraftMarker \/>/);
    for (const text of [footer, legal]) expect(text).not.toContain("to be confirmed");
  });

  it("labels the hero's figures as an example", () => {
    const hero = source("../components/hero-section.tsx");
    expect(hero).toContain("Example");
    expect(hero).toContain("{ex.counterparty}");
    expect(hero).toContain("{ex.settles}");
    expect(hero).toContain("{ex.note}");
  });
});

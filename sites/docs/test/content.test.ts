import { describe, expect, it } from "vitest";
import {
  GUIDE_SAMPLES,
  changelog,
  errorDocs,
  guideSample,
  quickstartSamples,
} from "../lib/content";
import { FACTS } from "../lib/facts";
import { readRepo } from "./openapi";

// vitest runs from sites/docs, as next build does, so the repo-relative reads match.
describe("docs content", () => {
  it("documents every error code with an HTTP status", () => {
    const errors = errorDocs();
    expect(errors.length).toBeGreaterThan(20);
    for (const e of errors) {
      expect(e.status).toBeGreaterThanOrEqual(400);
      expect(e.description.length).toBeGreaterThan(10);
    }
    expect(errors.map((e) => e.code)).toContain("FAUCET_EMPTY");
  });

  it("includes the three Quickstart samples verbatim", () => {
    const s = quickstartSamples();
    expect(s.curl).toContain("/v1/sandbox/faucet");
    expect(s.typescript).toContain('from "@weaveos/sdk"');
    expect(s.python).toContain("from weaveos import");
  });

  it("tells readers to run the TypeScript sample as an ES module (it uses top-level await)", () => {
    // tsx refuses top-level await in a .ts file outside a "type": "module" package.
    const s = quickstartSamples();
    expect(s.typescript).toContain("npx tsx quickstart.mts");
    expect(s.typescript).not.toMatch(/tsx quickstart\.ts\b/);
  });

  it("parses the changelog", () => {
    const [latest, first] = changelog();
    expect(latest).toMatchObject({ version: "0.2.0", date: "2026-12-03" });
    expect(latest!.items.join(" ")).toContain("POST /v1/site/interest");
    expect(latest!.items.join(" ")).toContain(FACTS.maxPerLock);
    expect(first).toMatchObject({ version: "0.1.0", date: "2026-12-03" });
  });
});

describe("guide samples", () => {
  const page = readRepo("sites/docs/app/guides/[slug]/page.tsx");
  const used = [...page.matchAll(/guideSample\("([^"]+)", "([^"]+)"\)/g)];

  it("shows only regions that exist", () => {
    expect(used.length).toBeGreaterThan(10);
    for (const [, file, region] of used) {
      expect(guideSample(file as (typeof GUIDE_SAMPLES)[number], region!).trim()).not.toBe("");
    }
  });

  it("shows every region of every sample", () => {
    for (const file of GUIDE_SAMPLES) {
      const src = readRepo(`sites/docs/samples/guides/${file}`);
      if (file.endsWith(".ts")) expect(src).toContain('from "@weaveos/sdk"');
      if (file.endsWith(".tsx")) expect(src).toContain('from "@weaveos/widget/react"');
      if (file.endsWith(".py")) expect(src).toContain("from weaveos import");
      const regions = [...src.matchAll(/^(?:\/\/|#|<!--) #region (\S+)/gm)];
      expect(regions.length, file).toBeGreaterThan(0);
      for (const [, region] of regions) {
        expect(
          used.some(([, f, r]) => f === file && r === region),
          `${file}#${region}`,
        ).toBe(true);
      }
    }
  });

  it("never prints a rate without the fee, deposit, date and counterparty", () => {
    for (const file of GUIDE_SAMPLES) {
      const src = readRepo(`sites/docs/samples/guides/${file}`);
      // Each statement (ending in a semicolon at the end of a line) that uses a rate.
      for (const stmt of src.split(/;\n/).filter((x) => /\.(?:rate|lockedRate)\b/.test(x))) {
        expect(stmt, `${file}: ${stmt}`).toMatch(/fee/);
        expect(stmt, `${file}: ${stmt}`).toMatch(/deposit/);
        expect(stmt, `${file}: ${stmt}`).toMatch(/maturity/);
        expect(stmt, `${file}: ${stmt}`).toMatch(/counterparty WeaveOS/);
      }
    }
  });
});

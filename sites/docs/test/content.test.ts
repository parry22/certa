import { describe, expect, it } from "vitest";
import { changelog, errorDocs, quickstartSamples } from "../lib/content";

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
    expect(s.typescript).toContain('from "@certa/sdk"');
    expect(s.python).toContain("from certa import");
  });

  it("tells readers to run the TypeScript sample as an ES module (it uses top-level await)", () => {
    // tsx refuses top-level await in a .ts file outside a "type": "module" package.
    const s = quickstartSamples();
    expect(s.typescript).toContain("npx tsx quickstart.mts");
    expect(s.typescript).not.toMatch(/tsx quickstart\.ts\b/);
  });

  it("parses the changelog", () => {
    expect(changelog()[0]).toMatchObject({ version: "0.1.0", date: "2026-12-03" });
  });
});

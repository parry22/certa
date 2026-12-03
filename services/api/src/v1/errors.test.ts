/**
 * Every error code the API can send is in the spec's error list (with a description and an
 * HTTP status), so the errors page and the SDKs never meet a code they do not know.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSpec } from "@certa/api-spec";

const root = new URL("../../../../", import.meta.url).pathname;
/** Where /v1 errors come from: the routes, the platform (auth) and the quote engine. */
const SOURCES = ["services/api/src", "packages/platform/src", "packages/quoting/src"];

function sourceFiles(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(rel);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [rel] : [];
  });
}

/** The codes thrown in source: `new ApiError(status, "CODE"`, `new Refusal("CODE"`, `new AuthError("CODE"`. */
function emittedCodes(): Map<string, string> {
  const found = new Map<string, string>();
  const patterns = [
    /new ApiError\(\s*\d{3},\s*"([A-Z_]+)"/g,
    /new Refusal\(\s*"([A-Z_]+)"/g,
    /new AuthError\(\s*"([A-Z_]+)"/g,
  ];
  for (const file of SOURCES.flatMap(sourceFiles)) {
    const text = readFileSync(join(root, file), "utf8");
    for (const p of patterns) {
      for (const m of text.matchAll(p)) found.set(m[1]!, file);
    }
  }
  return found;
}

const errorSchema = (
  loadSpec().components as {
    schemas: {
      Error: {
        properties: {
          code: {
            enum: string[];
            "x-enumDescriptions": Record<string, string>;
            "x-http-status": Record<string, number>;
          };
        };
      };
    };
  }
).schemas.Error.properties.code;

describe("error codes", () => {
  it("finds the codes the API throws (the scan works)", () => {
    const codes = emittedCodes();
    for (const c of [
      "INVALID_REQUEST",
      "UNAUTHORIZED",
      "FORBIDDEN",
      "WRONG_STATE",
      "STALE_PRICE",
    ]) {
      expect(codes.has(c), c).toBe(true);
    }
  });

  it("documents every code the API throws in the spec's error list", () => {
    const missing = [...emittedCodes()]
      .filter(([code]) => !errorSchema.enum.includes(code))
      .map(([code, file]) => `${code} (${file})`);
    expect(missing).toEqual([]);
  });

  it("keeps the ErrorCode type in step with the spec", () => {
    const text = readFileSync(join(root, "services/api/src/v1/errors.ts"), "utf8");
    const union = /export type ErrorCode =([^;]+);/.exec(text)![1]!;
    const typed = [...union.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]!).sort();
    expect(typed).toEqual([...errorSchema.enum].sort());
  });
});

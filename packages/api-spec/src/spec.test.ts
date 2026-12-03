import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { loadSpec, operations, specValidator } from "./index.js";

const spec = loadSpec();
const v = specValidator(spec);
const UUID = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";

describe("the OpenAPI spec", () => {
  it("is OpenAPI 3.1 with a unique operationId on every operation", () => {
    expect(spec.openapi).toBe("3.1.0");
    const ids = operations(spec).map((o) => o.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(25);
  });

  it("covers every endpoint the brief lists", () => {
    const have = new Set(operations(spec).map((o) => `${o.method.toUpperCase()} ${o.path}`));
    for (const e of [
      "POST /v1/quotes",
      "GET /v1/quotes/{id}",
      "POST /v1/locks",
      "GET /v1/locks",
      "GET /v1/locks/{id}",
      "POST /v1/locks/{id}/cancel",
      "POST /v1/locks/{id}/settle",
      "POST /v1/customers",
      "POST /v1/customers/{id}/kyb",
      "GET /v1/rates",
      "GET /v1/limits",
      "POST /v1/webhooks",
      "GET /v1/events",
    ]) {
      expect(have, e).toContain(e);
    }
  });

  it("needs an Idempotency-Key on every POST", () => {
    for (const op of operations(spec).filter((o) => o.method === "post")) {
      const key = op.parameters.find((p) => p.name === "Idempotency-Key");
      expect(key?.required, op.operationId).toBe(true);
    }
  });

  it("documents every error the server can send for an operation", () => {
    // 400: validation (any operation, unknown query parameters included). 429: the rate limit.
    // 401/403: credentials and scopes. 409/422: an idempotency key in use or reused.
    for (const op of operations(spec)) {
      const need = ["400", "429"];
      if (!op.public) need.push("401", "403");
      if (op.method === "post") need.push("409", "422");
      for (const s of need) expect(op.statuses, `${op.operationId} ${s}`).toContain(s);
    }
  });

  it("describes every error code, with its HTTP status, for the errors page", () => {
    interface CodeSchema {
      enum: string[];
      "x-enumDescriptions": Record<string, string>;
      "x-http-status": Record<string, number>;
    }
    const { code } = (
      spec.components as { schemas: { Error: { properties: { code: CodeSchema } } } }
    ).schemas.Error.properties;
    const codes = [...code.enum].sort();
    expect(Object.keys(code["x-enumDescriptions"]).sort()).toEqual(codes);
    expect(Object.keys(code["x-http-status"]).sort()).toEqual(codes);
    for (const s of Object.values(code["x-http-status"])) {
      expect(s >= 400 && s < 600).toBe(true);
    }
  });

  it("documents the error shape on every error response", () => {
    for (const op of operations(spec)) {
      for (const s of op.statuses.filter((s) => Number(s) >= 400)) {
        expect(
          v.response(op.operationId, Number(s), { code: "INTERNAL" }).length,
          `${op.operationId} ${s}`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it("validates a request: body, query (coerced) and headers", () => {
    const ok = v.request("createQuote", {
      headers: { "idempotency-key": "key-12345678" },
      body: {
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: "1000000",
        tenorSeconds: 86_400,
        customerId: UUID,
      },
    });
    expect(ok).toEqual([]);
    const bad = v.request("createQuote", {
      headers: {},
      body: { pair: "USDC/EURC", side: "sideways", usdcNotional: 5, customerId: UUID, x: 1 },
    });
    expect(bad.map((p) => p.field).sort()).toEqual([
      "body.side",
      "body.usdcNotional",
      "body.x",
      "header.idempotency-key",
    ]);
    const query = { limit: "5" };
    expect(v.request("listLocks", { query })).toEqual([]);
    expect(query.limit).toBe(5);
    expect(v.request("listLocks", { query: { limit: "500" } })[0]!.field).toBe("query.limit");
    expect(v.request("listLocks", { query: { colour: "red" } })[0]!.message).toMatch(/known/);
    expect(v.request("getLock", { params: { id: "nope" } })[0]!.field).toBe("path.id");
  });

  // Runs the generator and prettier as child processes: allow for a busy machine.
  it("keeps the generated types in step with the spec", { timeout: 60_000 }, () => {
    const cwd = new URL("..", import.meta.url).pathname;
    const out = join(mkdtempSync(join(tmpdir(), "certa-spec-")), "generated.ts");
    execFileSync("pnpm", ["exec", "openapi-typescript", "openapi.yaml", "--output", out], { cwd });
    const fresh = execFileSync(
      "pnpm",
      ["exec", "prettier", "--stdin-filepath", "src/generated.ts"],
      { cwd, encoding: "utf8", input: readFileSync(out, "utf8") },
    );
    expect(readFileSync(new URL("./generated.ts", import.meta.url), "utf8")).toBe(fresh);
  });
});

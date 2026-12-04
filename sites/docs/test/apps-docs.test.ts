/**
 * apps/docs (port 3005) has no test runner, so its page is checked here: every example must be
 * valid for its operation in packages/api-spec/openapi.yaml, and the page may not mention a
 * path, field, header or event the spec does not have.
 */
import { describe, expect, it } from "vitest";
import { EVENT_TYPES, EXAMPLES, curl } from "../../../apps/docs/app/examples";
import {
  deref,
  loadSpec,
  readRepo,
  specNames,
  specPathFor,
  validate,
  type Schema,
} from "./openapi";

const spec = loadSpec();
const page = readRepo("apps/docs/app/page.tsx");
const examples = readRepo("apps/docs/app/examples.ts");
const text = page + examples;

/** Header parameters in the spec, plus HTTP's own and the webhook signature header (SDK). */
const sigHeader = /SIGNATURE_HEADER = "([^"]+)"/.exec(
  readRepo("packages/sdk/src/webhooks.ts"),
)![1]!;
const headerParams = Object.values(spec.components.parameters)
  .filter((p) => p.in === "header")
  .map((p) => p.name as string);
const HEADERS = new Set(["Authorization", "Content-Type", sigHeader, ...headerParams]);

const eventTypes = (deref(spec, spec.components.schemas.EventType!).enum as string[]) ?? [];

describe("apps/docs examples match the spec", () => {
  for (const ex of EXAMPLES) {
    describe(`${ex.method} ${ex.path}`, () => {
      const op = spec.paths[ex.path]?.[ex.method.toLowerCase()];
      const params = (op?.parameters ?? []).map((p) => deref(spec, p));

      it("is an operation in the spec", () => {
        expect(op, `${ex.method} ${ex.path} is not in openapi.yaml`).toBeDefined();
      });

      it("sends a valid request", () => {
        const body = op!.requestBody?.content["application/json"].schema;
        if (body) expect(validate(spec, body, ex.body ?? {})).toEqual([]);
        else expect(ex.body).toBeUndefined();

        const query = params.filter((p) => p.in === "query");
        for (const [k, v] of Object.entries(ex.query ?? {})) {
          const p = query.find((q) => q.name === k);
          expect(p, `query parameter ${k}`).toBeDefined();
          // Comma lists (tenorSeconds) are one string in the spec too.
          expect(validate(spec, p!.schema as Schema, v, k)).toEqual([]);
        }
        for (const p of query.filter((q) => q.required))
          expect(ex.query).toHaveProperty(p.name as string);

        const id = params.find((p) => p.in === "path");
        if (id) expect(validate(spec, id.schema as Schema, ex.id, "id")).toEqual([]);
        else expect(ex.id).toBeUndefined();

        const idem = params.some((p) => p.name === "Idempotency-Key");
        expect(Boolean(ex.idempotencyKey)).toBe(idem);
        if (ex.idempotencyKey) {
          const s = params.find((p) => p.name === "Idempotency-Key")!.schema as Schema;
          expect(validate(spec, s, ex.idempotencyKey)).toEqual([]);
        }
      });

      it("shows a valid response", () => {
        const res = deref(spec, op!.responses[String(ex.status)]!) as {
          content: { "application/json": { schema: Schema } };
        };
        expect(validate(spec, res.content["application/json"].schema, ex.response)).toEqual([]);
      });

      it("never shows a rate without the fee, deposit, date and counterparty", () => {
        if (!/"(rate|lockedRate)":/.test(JSON.stringify(ex.response))) return;
        expect(ex.terms).toMatch(/fee/i);
        expect(ex.terms).toMatch(/deposit/i);
        expect(ex.terms).toMatch(/\b(19|20)\d\d\b|tenor/);
        expect(ex.terms).toMatch(/Counterparty: WeaveOS/);
      });

      it("builds a curl command with real headers only", () => {
        const c = curl(ex, "http://localhost:4000");
        for (const [, h] of c.matchAll(/-H "([^:]+):/g)) expect(HEADERS).toContain(h);
      });
    });
  }

  it("lists every webhook event, in the spec's order", () => {
    expect([...EVENT_TYPES]).toEqual(eventTypes);
  });
});

describe("apps/docs page text matches the spec", () => {
  const names = specNames(spec);

  it("mentions only paths the spec has", () => {
    const paths = [...text.matchAll(/\/v1\/[A-Za-z0-9_\-/{}]*[A-Za-z0-9_}]/g)].map((m) => m[0]);
    expect(paths.length).toBeGreaterThan(5);
    for (const p of paths) expect(specPathFor(spec, p), p).toBeDefined();
  });

  it("mentions only events the spec has", () => {
    for (const [e] of text.matchAll(/\b(?:quote|lock|deposit|customer)\.[a-z_]+\b/g)) {
      expect(eventTypes, e).toContain(e);
    }
  });

  it("names only fields, parameters and values the spec has", () => {
    for (const [, inner] of page.matchAll(/<code[^>]*>([^<{]+)<\/code>/g)) {
      const word = inner!.trim();
      const header = /^([A-Z][A-Za-z]*(?:-[A-Z][A-Za-z]*)+)(:|$)/.exec(word);
      if (header) expect(HEADERS, word).toContain(header[1]);
      else expect(names, word).toContain(word);
    }
  });

  it("names only real headers", () => {
    for (const [, h] of text.matchAll(/\b((?:WeaveOS|X)-[A-Z][A-Za-z-]*)/g))
      expect(HEADERS).toContain(h);
  });

  it("keeps none of the invented API", () => {
    for (const s of [
      "api.certa.finance",
      "ck_live_",
      "SELL_BASE",
      "deliverMinor",
      "maturitySeconds",
      "clientSpreadBps",
      "settlement-preview",
      "X-WeaveOS-Signature",
      "lock.exited",
      "lock.matured",
    ]) {
      expect(text).not.toContain(s);
    }
  });

  it("points at the sandbox API and the developer docs", () => {
    expect(page).toContain('process.env.NEXT_PUBLIC_CERTA_API_URL ?? "http://localhost:4000"');
    expect(page).toContain('process.env.NEXT_PUBLIC_CERTA_DOCS_URL ?? "http://localhost:3010"');
    expect(page).toContain("{`${docsUrl}/signup`}");
    expect(page).toMatch(/sandbox/i);
  });
});

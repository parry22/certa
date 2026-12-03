/**
 * The public API's OpenAPI 3.1 spec (decision P10): the source of truth that the server
 * validates requests against, the contract tests check responses against, and the TypeScript
 * types are generated from (`pnpm --filter @certa/api-spec generate`).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsImport from "ajv-formats";
import { parse } from "yaml";

export type * from "./generated.js";

// ajv-formats is CommonJS; under NodeNext its default import is the module object.
const addFormats = addFormatsImport as unknown as (ajv: Ajv2020) => Ajv2020;

export const SPEC_PATH = fileURLToPath(new URL("../openapi.yaml", import.meta.url));

type Json = Record<string, unknown>;

export interface SpecParameter {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required?: boolean;
  schema: Json;
}

export interface SpecOperation {
  operationId: string;
  method: "get" | "post" | "put" | "patch" | "delete";
  /** The OpenAPI path, e.g. `/v1/locks/{id}`. */
  path: string;
  /** Fastify's form of the path, e.g. `/v1/locks/:id`. */
  route: string;
  parameters: SpecParameter[];
  /** Whether the operation is public (`security: []`). */
  public: boolean;
  /** The security schemes it accepts. */
  security: string[];
  hasBody: boolean;
  statuses: string[];
}

/** The parsed spec, with every `$ref` left as it is. */
export function loadSpec(path = SPEC_PATH): Json {
  return parse(readFileSync(path, "utf8")) as Json;
}

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

function resolve(spec: Json, ref: string): Json {
  let node: unknown = spec;
  for (const part of ref.replace(/^#\//, "").split("/")) node = (node as Json)[part];
  if (node === undefined) throw new Error(`Unresolved $ref ${ref}`);
  return node as Json;
}

const deref = (spec: Json, v: Json): Json =>
  typeof v.$ref === "string" ? resolve(spec, v.$ref) : v;

/** Every operation in the spec. */
export function operations(spec: Json = loadSpec()): SpecOperation[] {
  const out: SpecOperation[] = [];
  const globalSecurity = (spec.security as Array<Json> | undefined) ?? [];
  for (const [path, item] of Object.entries(spec.paths as Record<string, Json>)) {
    for (const method of METHODS) {
      const op = item[method] as Json | undefined;
      if (!op) continue;
      const security = (op.security as Array<Json> | undefined) ?? globalSecurity;
      out.push({
        operationId: op.operationId as string,
        method,
        path,
        route: path.replace(/\{(\w+)\}/g, ":$1"),
        parameters: ((op.parameters as Json[] | undefined) ?? []).map(
          (p) => deref(spec, p) as unknown as SpecParameter,
        ),
        public: security.length === 0,
        security: security.flatMap((s) => Object.keys(s)),
        hasBody: op.requestBody !== undefined,
        statuses: Object.keys(op.responses as Json),
      });
    }
  }
  return out;
}

export interface Problem {
  /** Where: `body.usdcNotional`, `query.limit`, `header.idempotency-key`. */
  field: string;
  message: string;
}

export interface RequestParts {
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  headers?: Record<string, unknown>;
  body?: unknown;
}

export interface SpecValidator {
  /** Problems with a request, empty when it matches the spec. Query values are coerced. */
  request(operationId: string, req: RequestParts): Problem[];
  /** Problems with a response body for `status`, empty when it matches the spec. */
  response(operationId: string, status: number, body: unknown): Problem[];
  /** Problems with a webhook delivery's body for event type `name`, empty when it matches. */
  webhook(name: string, body: unknown): Problem[];
}

const SPEC_ID = "https://certa.invalid/openapi.json";

function problems(where: string, errors: ErrorObject[] | null | undefined): Problem[] {
  return (errors ?? []).map((e) => {
    const missing =
      e.keyword === "required"
        ? `.${(e.params as { missingProperty: string }).missingProperty}`
        : "";
    const extra =
      e.keyword === "additionalProperties"
        ? `.${(e.params as { additionalProperty: string }).additionalProperty}`
        : "";
    const path = e.instancePath.replace(/^\//, "").replace(/\//g, ".");
    const field = `${where}${path ? `.${path}` : ""}${missing}${extra}`;
    const message =
      e.keyword === "additionalProperties" ? "is not a known field" : (e.message ?? "is not valid");
    return { field, message };
  });
}

/** Compile validators for every operation. */
export function specValidator(spec: Json = loadSpec()): SpecValidator {
  const ajv = new Ajv2020({
    strict: false,
    allErrors: true,
    coerceTypes: false,
    useDefaults: false,
  });
  addFormats(ajv);
  ajv.addSchema({ ...spec, $id: SPEC_ID });
  const queryAjv = new Ajv2020({ strict: false, allErrors: true, coerceTypes: true });
  addFormats(queryAjv);
  queryAjv.addSchema({ ...spec, $id: SPEC_ID });

  const ref = (schema: Json): Json =>
    typeof schema.$ref === "string" ? { $ref: `${SPEC_ID}${schema.$ref}` } : rewrite(schema);
  // Point local refs inside inline schemas at the spec document.
  const rewrite = (v: Json): Json =>
    JSON.parse(JSON.stringify(v).replace(/"\$ref":"#\//g, `"$ref":"${SPEC_ID}#/`)) as Json;

  const req = new Map<
    string,
    Array<{ where: string; fn: ValidateFunction; pick: (r: RequestParts) => unknown }>
  >();
  const res = new Map<string, Map<string, ValidateFunction | null>>();

  for (const item of Object.values(spec.paths as Record<string, Json>)) {
    for (const method of METHODS) {
      const op = item[method] as Json | undefined;
      if (!op) continue;
      const id = op.operationId as string;
      const checks: Array<{
        where: string;
        fn: ValidateFunction;
        pick: (r: RequestParts) => unknown;
      }> = [];
      const params = ((op.parameters as Json[] | undefined) ?? []).map(
        (p) => deref(spec, p) as unknown as SpecParameter,
      );
      for (const loc of ["path", "query", "header"] as const) {
        const ps = params.filter((p) => p.in === loc);
        if (ps.length === 0 && loc !== "query") continue;
        // Headers are case-insensitive: Node gives them lower-cased.
        const name = (p: SpecParameter) => (loc === "header" ? p.name.toLowerCase() : p.name);
        const schema = {
          type: "object",
          properties: Object.fromEntries(ps.map((p) => [name(p), ref(p.schema)])),
          required: ps.filter((p) => p.required).map(name),
          // Unknown query parameters are refused; other headers are of course allowed.
          additionalProperties: loc !== "query",
        };
        const fn = (loc === "header" ? ajv : queryAjv).compile(schema);
        const key = loc === "path" ? "params" : loc === "query" ? "query" : "headers";
        checks.push({ where: loc === "path" ? "path" : loc, fn, pick: (r) => r[key] ?? {} });
      }
      const body = op.requestBody as Json | undefined;
      if (body) {
        const content = (body.content as Json)["application/json"] as Json;
        const fn = ajv.compile(ref(content.schema as Json));
        const required = body.required === true;
        checks.push({
          where: "body",
          fn,
          pick: (r) => (r.body === undefined && !required ? {} : r.body),
        });
      }
      req.set(id, checks);
      const byStatus = new Map<string, ValidateFunction | null>();
      for (const [status, r] of Object.entries(op.responses as Record<string, Json>)) {
        const resolved = deref(spec, r);
        const content = (resolved.content as Json | undefined)?.["application/json"] as
          Json | undefined;
        byStatus.set(status, content ? ajv.compile(ref(content.schema as Json)) : null);
      }
      res.set(id, byStatus);
    }
  }

  const hooks = new Map<string, ValidateFunction>();
  for (const [name, item] of Object.entries((spec.webhooks ?? {}) as Record<string, Json>)) {
    const body = (item.post as Json | undefined)?.requestBody as Json | undefined;
    const content = (body?.content as Json | undefined)?.["application/json"] as Json | undefined;
    if (content) hooks.set(name, ajv.compile(ref(content.schema as Json)));
  }

  return {
    webhook(name, body) {
      const fn = hooks.get(name);
      if (!fn) throw new Error(`No webhook ${name} in the spec`);
      return fn(body) ? [] : problems("body", fn.errors);
    },
    request(operationId, r) {
      const checks = req.get(operationId);
      if (!checks) throw new Error(`No operation ${operationId} in the spec`);
      const out: Problem[] = [];
      for (const c of checks) {
        if (!c.fn(c.pick(r))) out.push(...problems(c.where, c.fn.errors));
      }
      return out;
    },
    response(operationId, status, body) {
      const byStatus = res.get(operationId);
      if (!byStatus) throw new Error(`No operation ${operationId} in the spec`);
      const fn = byStatus.get(String(status));
      if (fn === undefined) {
        return [{ field: "status", message: `${status} is not a documented response` }];
      }
      if (fn === null) return [];
      return fn(body) ? [] : problems("response", fn.errors);
    },
  };
}

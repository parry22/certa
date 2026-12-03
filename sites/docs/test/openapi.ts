/**
 * A small validator for the parts of JSON Schema that packages/api-spec/openapi.yaml uses
 * ($ref, allOf, oneOf, not, type, enum, const, pattern, uuid and date-time formats, bounds,
 * required, additionalProperties and unevaluatedProperties false), so the docs can check their
 * examples against the spec without another dependency.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";

export type Schema = { [k: string]: unknown };
export interface Operation {
  parameters?: Schema[];
  requestBody?: { content: { "application/json": { schema: Schema } } };
  responses: Record<string, Schema>;
}
export interface Spec {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema>; parameters: Record<string, Schema> };
}

// vitest runs from sites/docs, as next build does.
export const repoRoot = path.join(process.cwd(), "../..");
export const readRepo = (rel: string) => readFileSync(path.join(repoRoot, rel), "utf8");
export const loadSpec = () => parse(readRepo("packages/api-spec/openapi.yaml")) as Spec;

/** Follow a local `$ref` (`#/components/...`). */
export function deref<T = Schema>(spec: Spec, s: Schema): T {
  let cur: Schema = s;
  while (typeof cur.$ref === "string") {
    cur = cur.$ref
      .slice(2)
      .split("/")
      .reduce<Schema>((o, k) => o[k] as Schema, spec as unknown as Schema);
  }
  return cur as T;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * A spec `pattern` as a RegExp. JSON Schema patterns are ECMA-262 with Unicode semantics (as
 * ajv compiles them), so they need the `u` flag: `\p{Cc}` means nothing without it.
 */
export const patternRegExp = (pattern: string) => new RegExp(pattern, "u");

/** Every `pattern` in the spec, with where it is. */
export function specPatterns(spec: Spec): Array<{ at: string; pattern: string }> {
  const out: Array<{ at: string; pattern: string }> = [];
  const walk = (node: unknown, at: string) => {
    if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${at}[${i}]`));
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node as Schema)) {
      if (k === "pattern" && typeof v === "string") out.push({ at, pattern: v });
      else walk(v, `${at}/${k}`);
    }
  };
  walk(spec, "#");
  return out;
}

/** String length as JSON Schema counts it: characters (code points), not UTF-16 units. */
const charLength = (v: string) => [...v].length;

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

/** Property names a schema (with its allOf members) declares. */
function declared(spec: Spec, s: Schema): Set<string> {
  const r = deref(spec, s);
  const names = new Set(Object.keys((r.properties as Schema | undefined) ?? {}));
  for (const m of (r.allOf as Schema[] | undefined) ?? []) {
    for (const n of declared(spec, m)) names.add(n);
  }
  return names;
}

/** Every way `value` breaks `schema`; empty when it is valid. */
export function validate(spec: Spec, schema: Schema, value: unknown, at = "$"): string[] {
  const s = deref(spec, schema);
  const errs: string[] = [];
  const t = typeOf(value);

  for (const m of (s.allOf as Schema[] | undefined) ?? [])
    errs.push(...validate(spec, m, value, at));
  if (s.oneOf) {
    const ok = (s.oneOf as Schema[]).filter((m) => validate(spec, m, value, at).length === 0);
    if (ok.length !== 1) errs.push(`${at}: matches ${ok.length} of oneOf`);
  }
  if (s.not && validate(spec, s.not as Schema, value, at).length === 0) {
    errs.push(`${at}: matches "not"`);
  }
  if (s.type) {
    const types = Array.isArray(s.type) ? (s.type as string[]) : [s.type as string];
    const fits = types.some((x) => x === t || (x === "number" && t === "integer"));
    if (!fits) errs.push(`${at}: ${t}, expected ${types.join(" or ")}`);
  }
  if (s.enum && !(s.enum as unknown[]).includes(value)) {
    errs.push(`${at}: ${JSON.stringify(value)} is not one of ${JSON.stringify(s.enum)}`);
  }
  if ("const" in s && s.const !== value) errs.push(`${at}: must be ${JSON.stringify(s.const)}`);

  if (typeof value === "string") {
    if (s.pattern && !patternRegExp(s.pattern as string).test(value)) {
      errs.push(`${at}: "${value.slice(0, 40)}" does not match ${String(s.pattern)}`);
    }
    if (s.format === "uuid" && !UUID.test(value)) errs.push(`${at}: not a uuid`);
    if (s.format === "date-time" && !(DATE_TIME.test(value) && !isNaN(Date.parse(value)))) {
      errs.push(`${at}: not a date-time`);
    }
    const len = charLength(value);
    if (typeof s.minLength === "number" && len < s.minLength) errs.push(`${at}: short`);
    if (typeof s.maxLength === "number" && len > s.maxLength) errs.push(`${at}: long`);
  }
  if (typeof value === "number") {
    if (typeof s.minimum === "number" && value < s.minimum) errs.push(`${at}: below minimum`);
    if (typeof s.maximum === "number" && value > s.maximum) errs.push(`${at}: above maximum`);
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === "number" && value.length < s.minItems) errs.push(`${at}: few`);
    if (typeof s.maxItems === "number" && value.length > s.maxItems) errs.push(`${at}: many`);
    if (s.items)
      value.forEach((v, i) => errs.push(...validate(spec, s.items as Schema, v, `${at}[${i}]`)));
  }
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    const props = (s.properties as Record<string, Schema> | undefined) ?? {};
    for (const r of (s.required as string[] | undefined) ?? []) {
      if (!(r in obj)) errs.push(`${at}: missing ${r}`);
    }
    for (const [k, v] of Object.entries(obj)) {
      if (props[k]) errs.push(...validate(spec, props[k], v, `${at}.${k}`));
    }
    const closed = s.additionalProperties === false || s.unevaluatedProperties === false;
    if (closed) {
      const allowed = declared(spec, s);
      for (const k of Object.keys(obj)) if (!allowed.has(k)) errs.push(`${at}: unknown field ${k}`);
    }
  }
  return errs;
}

/** Every name the spec gives a field, parameter or enum value. */
export function specNames(spec: Spec): Set<string> {
  const names = new Set<string>();
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const o = node as Schema;
    if (o.properties && typeof o.properties === "object") {
      for (const k of Object.keys(o.properties)) names.add(k);
    }
    if (typeof o.name === "string" && typeof o.in === "string") names.add(o.name);
    if (Array.isArray(o.enum)) for (const e of o.enum) if (typeof e === "string") names.add(e);
    Object.values(o).forEach(walk);
  };
  walk(spec);
  return names;
}

/** The spec path a concrete or templated `/v1/...` path belongs to, if any. */
export function specPathFor(spec: Spec, p: string): string | undefined {
  return Object.keys(spec.paths).find((tpl) =>
    new RegExp(`^${tpl.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(p),
  );
}

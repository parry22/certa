// Generate weaveos/models.py (TypedDicts) from packages/api-spec/openapi.yaml.
// Run from the repo root: node sdks/python/scripts/generate-models.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../../packages/api-spec/package.json", import.meta.url));
const { parse } = require("yaml");
const spec = parse(
  readFileSync(new URL("../../../packages/api-spec/openapi.yaml", import.meta.url), "utf8"),
);
const schemas = spec.components.schemas;

const refName = (ref) => ref.split("/").pop();

function py(s) {
  if (!s) return "Any";
  if (s.$ref) return `"${refName(s.$ref)}"`;
  if (s.oneOf) return `Union[${s.oneOf.map(py).join(", ")}]`;
  if (s.allOf && s.allOf.length === 1) return py(s.allOf[0]);
  if (s.enum) return `Literal[${s.enum.map((v) => JSON.stringify(v)).join(", ")}]`;
  if (s.const !== undefined) return `Literal[${JSON.stringify(s.const)}]`;
  const t = Array.isArray(s.type) ? s.type : [s.type];
  const parts = t.map((x) => {
    switch (x) {
      case "string":
        return "str";
      case "integer":
        return "int";
      case "number":
        return "float";
      case "boolean":
        return "bool";
      case "null":
        return "None";
      case "array":
        return `List[${py(s.items)}]`;
      case "object":
        return "Dict[str, Any]";
      default:
        return "Any";
    }
  });
  return parts.length === 1
    ? parts[0]
    : `Optional[${parts.filter((p) => p !== "None").join(", ")}]`;
}

/** Properties and required names of an object schema, following allOf. */
function fields(s) {
  if (s.allOf) {
    const out = { props: {}, required: new Set() };
    for (const part of s.allOf) {
      const f = fields(part.$ref ? schemas[refName(part.$ref)] : part);
      Object.assign(out.props, f.props);
      f.required.forEach((r) => out.required.add(r));
    }
    return out;
  }
  return { props: s.properties ?? {}, required: new Set(s.required ?? []) };
}

const PY_KEYWORDS = new Set(
  "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(
    " ",
  ),
);

const lines = [
  '"""Types of the WeaveOS API, generated from its OpenAPI spec. Do not edit by hand."""',
  "",
  "from __future__ import annotations",
  "",
  "import sys",
  "from typing import Any, Dict, List, Literal, Optional, Union",
  "",
  "if sys.version_info >= (3, 11):",
  "    from typing import NotRequired, TypedDict",
  "else:",
  "    from typing_extensions import NotRequired, TypedDict",
  "",
];
for (const [name, s] of Object.entries(schemas)) {
  const isObject = s.type === "object" || s.allOf || s.properties;
  if (!isObject) {
    // A bare reference is a name, not a forward-reference string, at module level.
    lines.push("", `${name} = ${py(s).replace(/^"(\w+)"$/, "$1")}`);
    continue;
  }
  const { props, required } = fields(s);
  const entries = Object.entries(props);
  const field = (k, v) => (required.has(k) ? py(v) : `NotRequired[${py(v)}]`);
  // A field named like a Python keyword (e.g. `pass`) cannot be a class attribute: use the
  // functional TypedDict syntax for that type.
  if (entries.some(([k]) => PY_KEYWORDS.has(k) || !/^[A-Za-z_]\w*$/.test(k))) {
    lines.push("", "");
    if (s.description) lines.push(`# ${s.description.replace(/\s+/g, " ").trim()}`);
    lines.push(`${name} = TypedDict(`, `    "${name}",`, "    {");
    for (const [k, v] of entries) lines.push(`        ${JSON.stringify(k)}: ${field(k, v)},`);
    lines.push("    },", ")");
    continue;
  }
  lines.push("", "", `class ${name}(TypedDict):`);
  if (s.description) lines.push(`    """${s.description.replace(/\s+/g, " ").trim()}"""`, "");
  if (entries.length === 0) lines.push("    pass");
  for (const [k, v] of entries) lines.push(`    ${k}: ${field(k, v)}`);
}
writeFileSync(new URL("../certa/models.py", import.meta.url), lines.join("\n") + "\n");
console.log(`weaveos/models.py: ${Object.keys(schemas).length} types`);

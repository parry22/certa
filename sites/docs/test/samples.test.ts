/**
 * Decision X14: every snippet the docs show comes from a sample file that something checks.
 * TypeScript samples typecheck against packages/sdk (and packages/widget) with the site; this
 * file checks the rest (HTML, Python, curl, JSON) against the code and the OpenAPI spec, and
 * fails if a page types API or SDK code inline again.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GUIDE_SAMPLES, guideSample, quickstartSamples, sample } from "../lib/content";
import { FACTS } from "../lib/facts";
import { deref, loadSpec, readRepo, repoRoot, specPathFor, validate, type Schema } from "./openapi";

const spec = loadSpec();
const UUID = "4f9d6c1e-8a2b-4c3d-9e8f-0a1b2c3d4e5f";

/** Source files of the site's pages and components, relative to sites/docs. */
function tsxFiles(dir: string): string[] {
  return readdirSync(path.join(repoRoot, "sites/docs", dir), {
    recursive: true,
    encoding: "utf8",
  })
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => path.join(dir, f));
}
const SOURCES = [...tsxFiles("app"), ...tsxFiles("components")].map((f) => ({
  file: f,
  src: readRepo(`sites/docs/${f}`),
}));

describe("code blocks come from sample files (X14)", () => {
  /** Text that is a call of the API or the SDK, or code that uses one. */
  const API_CODE =
    /\bweaveos\.|@weaveos\/|\/v1\/|\bcurl\b|\bfetch\(|\bimport\b|\brequire\(|construct_event|<weaveos-|"(?:code|id|quoteId|customerId)"\s*:/;

  /** What may fill a code block, besides a template literal with no API code in it. */
  const ALLOWED: RegExp[] = [
    /^guideSample\("[^"]+", "[^"]+"\)$/, // a region of samples/guides
    /^sample\("[^"]+"\)(?:\.trimEnd\(\))?$/, // a whole file under samples
  ];
  /** Components that show what their callers pass; their callers are checked below. */
  const PASS_THROUGH: Record<string, string> = {
    "components/code.tsx": 'children.replace(/^\\n/, "")', // <Code>
    "components/code-tabs.tsx": "t.code", // <CodeTabs>
    "components/signup-form.tsx": "state.key", // the sandbox key the API just issued
  };

  /** Every way `src` shows code that no sample file holds. */
  function inlineCode(file: string, src: string): string[] {
    const bad: string[] = [];
    const check = (expr: string) => {
      const e = expr.trim();
      if (PASS_THROUGH[file] === e || ALLOWED.some((r) => r.test(e))) return;
      const literal = /^`([\s\S]*)`$|^"([^"]*)"$/.exec(e);
      if (literal && !API_CODE.test(literal[1] ?? literal[2]!)) return;
      bad.push(`${file}: ${e.slice(0, 80)}`);
    };
    for (const [, inner] of src.matchAll(/<Code>([\s\S]*?)<\/Code>/g)) {
      const m = /^\{([\s\S]*)\}$/.exec(inner!.trim());
      if (m) check(m[1]!);
      else bad.push(`${file}: <Code>${inner!.slice(0, 80)}`);
    }
    for (const [, inner] of src.matchAll(/<pre\b[^>]*>([\s\S]*?)<\/pre>/g)) {
      const m = /^<code>\{([\s\S]*)\}<\/code>$/.exec(inner!.trim());
      if (m) check(m[1]!);
      else bad.push(`${file}: <pre>${inner!.slice(0, 80)}`);
    }
    for (const [, tabs] of src.matchAll(/<CodeTabs[\s\S]*?tabs=\{\[([\s\S]*?)\]\}/g)) {
      for (const [, code] of tabs!.matchAll(/code: ([^}]+?)\s*\}/g)) {
        // Only the Quickstart's files, which docs/samples runs (scripts/run-samples.sh).
        if (!(/^s\.(curl|typescript|python)$/.test(code!) && /= quickstartSamples\(\)/.test(src)))
          bad.push(`${file}: CodeTabs code ${code}`);
      }
    }
    return bad;
  }

  it("finds the code blocks of the site", () => {
    const blocks = SOURCES.map((s) => (s.src.match(/<Code>|<pre\b/g) ?? []).length);
    expect(blocks.reduce((a, b) => a + b, 0)).toBeGreaterThan(30);
  });

  it("shows no API or SDK code typed inline in a page", () => {
    expect(SOURCES.flatMap((s) => inlineCode(s.file, s.src))).toEqual([]);
  });

  it("would catch a snippet typed inline", () => {
    const page = (code: string) => `<p>Lock it:</p>\n<Code>{\`\n${code}\n\`}</Code>`;
    expect(inlineCode("app/x.tsx", page("await weaveos.locks.create({ quoteId });"))).toHaveLength(
      1,
    );
    expect(inlineCode("app/x.tsx", page("curl -X POST $API/v1/locks"))).toHaveLength(1);
    expect(
      inlineCode("app/x.tsx", '<pre className="code">\n<code>{`{ "code": "X" }`}</code></pre>'),
    ).toHaveLength(1);
    expect(
      inlineCode("app/x.tsx", "<Code>from weaveos import construct_event</Code>"),
    ).toHaveLength(1);
    expect(inlineCode("app/x.tsx", '<Code>{guideSample("webhooks.ts", "verify")}</Code>')).toEqual(
      [],
    );
  });

  it("keeps TypeScript samples' names apart, so tsc checks each of them", () => {
    // tsc leaves out x.tsx when x.ts exists: the .tsx would silently go unchecked.
    const ts = GUIDE_SAMPLES.filter((f) => /\.tsx?$/.test(f)).map((f) => f.replace(/x$/, ""));
    expect(new Set(ts).size).toBe(ts.length);
  });
});

describe("the Lock button's HTML sample matches packages/widget", () => {
  const html = guideSample("lock-button.html", "script");
  const element = readRepo("packages/widget/src/element.ts");
  const pkg = JSON.parse(readRepo("packages/widget/package.json")) as {
    version: string;
    exports: Record<string, unknown>;
  };

  it("loads the published script build", () => {
    const src = /<script src="([^"]+)"><\/script>/.exec(html)![1]!;
    const bundle = /const out = "([^"]+)"/.exec(readRepo("packages/widget/scripts/bundle.mjs"))![1];
    expect(src).toBe(`https://unpkg.com/@weaveos/widget@${pkg.version}/${bundle}`);
    expect(pkg.exports["./script"]).toBe(`./${bundle}`);
  });

  it("uses the element's name, its attributes and its event", () => {
    const tag = /defineLockButton\(name = "([^"]+)"\)/.exec(element)![1]!;
    const attrs = [.../const ATTRS = \[([\s\S]*?)\]/.exec(element)![1]!.matchAll(/"([^"]+)"/g)].map(
      (m) => m[1],
    );
    const el = new RegExp(`<${tag}([\\s\\S]*?)></${tag}>`).exec(html);
    expect(el, `<${tag}>`).not.toBeNull();
    const used = [...el![1]!.matchAll(/([a-z-]+)="/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(4);
    for (const a of used) expect(attrs, a).toContain(a);
    expect(html).toContain(`querySelector("${tag}")`);

    const [, event, detail] = /addEventListener\("([^"]+)", \(e\) => \w+\(e\.detail\.(\w+)\)/.exec(
      html,
    )!;
    expect(element).toContain(`new CustomEvent("${event}", {\n          detail: { ${detail}:`);
  });

  it("passes a customer token, not an API key", () => {
    const token = /token="([^"]+)"/.exec(html)![1]!;
    expect(token).toMatch(/^ct_test_/);
  });
});

describe("Python snippets call what sdks/python has", () => {
  const sdkFiles = readdirSync(path.join(repoRoot, "sdks/python/weaveos"))
    .filter((f) => f.endsWith(".py"))
    .map((f) => readRepo(`sdks/python/weaveos/${f}`));
  const exported = [
    ...(/__all__ = \[([\s\S]*?)\]/
      .exec(readRepo("sdks/python/weaveos/__init__.py"))![1]!
      .matchAll(/"([^"]+)"/g) ?? []),
  ].map((m) => m[1]!);
  const client = readRepo("sdks/python/weaveos/client.py");

  /** The text between the parenthesis at `open` and the one that closes it. */
  function inside(s: string, open: number): string {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
      if ("([{".includes(s[i]!)) depth++;
      if (")]}".includes(s[i]!) && --depth === 0) return s.slice(open + 1, i);
    }
    throw new Error(`unclosed: ${s.slice(open, open + 40)}`);
  }
  /** Split on the commas that are not nested in brackets or strings. */
  function topLevel(args: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let quote = "";
    let cur = "";
    for (const ch of args) {
      if (quote) quote = ch === quote ? "" : quote;
      else if (ch === '"' || ch === "'") quote = ch;
      else if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch)) depth--;
      else if (ch === "," && depth === 0) {
        out.push(cur);
        cur = "";
        continue;
      }
      cur += ch;
    }
    return [...out, cur].map((a) => a.trim()).filter(Boolean);
  }
  interface Params {
    positional: number;
    names: Set<string>;
    anyKeyword: boolean;
  }
  /** The parameters of `def name(...)` in `src` (after `self`). */
  function params(src: string, name: string): Params | undefined {
    const at = src.search(new RegExp(`def ${name}\\(`));
    if (at < 0) return undefined;
    const list = topLevel(inside(src, src.indexOf("(", at)))
      .map((p) => p.split(/[:=]/)[0]!.trim())
      .filter((p) => p !== "self");
    const star = list.findIndex((p) => p.startsWith("*"));
    return {
      positional: star < 0 ? list.length : star,
      names: new Set(list.filter((p) => !p.startsWith("*"))),
      anyKeyword: list.some((p) => p.startsWith("**")),
    };
  }
  /** Every way the call `args` does not fit `p`. */
  function misfits(call: string, args: string, p: Params): string[] {
    const parts = topLevel(args);
    const kw = parts.map((a) => /^(\w+)=(?!=)/.exec(a)?.[1]).filter((k): k is string => !!k);
    const positional = parts.length - kw.length;
    const bad = kw.filter((k) => !p.names.has(k) && !p.anyKeyword).map((k) => `${call}: ${k}=`);
    if (positional > p.positional) bad.push(`${call}: ${positional} positional arguments`);
    return bad;
  }
  /** `src` without its `#` comments (a comment's commas and brackets are not arguments). */
  const uncommented = (src: string) =>
    src
      .split("\n")
      .map((line) => {
        let quote = "";
        for (let i = 0; i < line.length; i++) {
          const ch = line[i]!;
          if (quote) quote = ch === quote ? "" : quote;
          else if (ch === '"' || ch === "'") quote = ch;
          else if (ch === "#") return line.slice(0, i);
        }
        return line;
      })
      .join("\n");
  /** Every call `code` makes into the SDK that the SDK does not have. */
  function check(code: string): string[] {
    const snippet = uncommented(code);
    const bad: string[] = [];
    const names = [...snippet.matchAll(/^from weaveos import (.+)$/gm)].flatMap(([, n]) =>
      n!.split(",").map((x) => x.trim()),
    );
    for (const n of names) if (!exported.includes(n)) bad.push(`weaveos has no ${n}`);
    for (const n of names) {
      for (const m of snippet.matchAll(new RegExp(`\\b${n}\\(`, "g"))) {
        const args = inside(snippet, m.index + n.length);
        if (n === "WeaveOS") {
          bad.push(
            ...misfits(
              n,
              args,
              params(client.slice(client.indexOf("class WeaveOS:")), "__init__")!,
            ),
          );
          continue;
        }
        const p = sdkFiles.map((s) => params(s, n)).find(Boolean);
        if (!p) bad.push(`no def ${n}`);
        else bad.push(...misfits(n, args, p));
      }
    }
    // weaveos.<resource>.<method>(...) on a client.
    for (const m of snippet.matchAll(/\bweaveos\.(\w+)\.(\w+)\(/g)) {
      const [, resource, method] = m;
      const cls = new RegExp(`self\\.${resource} = (\\w+)\\(self\\)`).exec(client)?.[1];
      if (!cls) {
        bad.push(`no weaveos.${resource}`);
        continue;
      }
      const body = client.slice(client.indexOf(`class ${cls}(`)).split(/\nclass /)[0]!;
      const p = params(body, method!);
      if (!p) bad.push(`no weaveos.${resource}.${method}`);
      else
        bad.push(
          ...misfits(
            `weaveos.${resource}.${method}`,
            inside(snippet, m.index + m[0].length - 1),
            p,
          ),
        );
    }
    return bad;
  }

  const snippets = {
    "guides/webhooks.py#verify": guideSample("webhooks.py", "verify"),
    "guides/window-locks.py#drawdown": guideSample("window-locks.py", "drawdown"),
    "quickstart.py": quickstartSamples().python,
  };
  for (const [name, snippet] of Object.entries(snippets)) {
    it(name, () => {
      expect(snippet).toMatch(/from weaveos import/);
      expect(check(snippet)).toEqual([]);
    });
  }

  it("would catch a method or argument the SDK lacks", () => {
    expect(check("from weaveos import construct_event\nconstruct_event(a, b, c, d)")).toHaveLength(
      1,
    );
    expect(check("from weaveos import parse_event\n")).toHaveLength(1);
    expect(check("weaveos.locks.exit(lock_id)")).toHaveLength(1);
    expect(check("weaveos.locks.wait_for(lock_id, statuses, timeout=5, colour=1)")).toHaveLength(1);
  });
});

describe("HTTP in the docs matches the spec", () => {
  /** Header parameters in the spec, plus HTTP's own. */
  const HEADERS = new Set([
    "Authorization",
    "Content-Type",
    ...Object.values(spec.components.parameters)
      .filter((p) => p.in === "header")
      .map((p) => p.name as string),
  ]);
  const operation = (method: string, p: string) => {
    const tpl = specPathFor(spec, p.split("?")[0]!);
    return tpl ? spec.paths[tpl]?.[method.toLowerCase()] : undefined;
  };

  it("names only operations the spec has, in every page", () => {
    const seen: string[] = [];
    for (const { file, src } of SOURCES) {
      const text = src.replace(/\{"\{(\w+)\}"\}/g, "{$1}"); // JSX for a literal {id}
      for (const [, method, p] of text.matchAll(
        /\b(GET|POST|PUT|PATCH|DELETE) (\/v1\/[A-Za-z0-9_\-/{}]*[A-Za-z0-9_}])/g,
      )) {
        seen.push(`${method} ${p}`);
        expect(operation(method!, p!), `${file}: ${method} ${p}`).toBeDefined();
      }
      for (const [p] of text.matchAll(/\/v1\/[A-Za-z0-9_\-/{}]*[A-Za-z0-9_}]/g))
        expect(specPathFor(spec, p), `${file}: ${p}`).toBeDefined();
    }
    expect(seen.length).toBeGreaterThan(8);
  });

  describe("the curl Quickstart", () => {
    const sh = quickstartSamples().curl;
    /** A shell word with its variables and command substitutions filled in. */
    const word = (w: string) =>
      (w.startsWith("'")
        ? w.slice(1, -1)
        : w
            .replace(/^"|"$/g, "")
            .replace(/\$\([^)]*\)/g, UUID)
            .replace(/\\"/g, '"')
      ).replace(/\$\{?[A-Z_]+\}?/g, UUID);

    const posts = [
      ...sh.matchAll(/\bpost ("[^"]*"|\S+) ('[^']*'|"(?:\$\([^)]*\)|\\.|[^"\\])*")/g),
    ].map(([, p, body]) => ({ path: word(p!), body: JSON.parse(word(body!)) as unknown }));
    const gets = [...sh.matchAll(/\b(?:get|wait_until) ("[^"]*"|\S+)/g)]
      .map(([, p]) => word(p!))
      .filter((p) => p.startsWith("/"));

    it("finds its calls", () => {
      expect(posts.length).toBeGreaterThan(5);
      expect(gets.length).toBeGreaterThan(2);
    });

    it("POSTs valid bodies to real operations", () => {
      for (const { path: p, body } of posts) {
        const op = operation("POST", p);
        expect(op, `POST ${p}`).toBeDefined();
        const schema = op!.requestBody?.content["application/json"].schema;
        expect(schema, `POST ${p} takes a body`).toBeDefined();
        expect(validate(spec, schema!, body), `POST ${p}`).toEqual([]);
      }
    });

    it("GETs real operations with real query parameters", () => {
      for (const p of gets) {
        const op = operation("GET", p);
        expect(op, `GET ${p}`).toBeDefined();
        const query = (op!.parameters ?? [])
          .map((x) => deref(spec, x))
          .filter((x) => x.in === "query");
        for (const [k, v] of new URLSearchParams(p.split("?")[1] ?? "")) {
          const q = query.find((x) => x.name === k);
          expect(q, `${p}: ${k}`).toBeDefined();
          const value = (q!.schema as Schema).type === "integer" ? Number(v) : v;
          expect(validate(spec, q!.schema as Schema, value, k)).toEqual([]);
        }
      }
    });

    it("sends only real headers, and an Idempotency-Key on every POST that takes one", () => {
      for (const [, h] of sh.matchAll(/-H "([^:]+):/g)) expect(HEADERS).toContain(h);
      expect(sh).toMatch(/post\(\) \{[^}]*-H "Idempotency-Key: /);
      for (const { path: p } of posts) {
        const params = (operation("POST", p)!.parameters ?? []).map((x) => deref(spec, x));
        expect(
          params.map((x) => x.name),
          p,
        ).toContain("Idempotency-Key");
      }
    });
  });

  it("shows an error body the API sends", () => {
    const body = JSON.parse(sample("errors/error.json")) as Record<string, string>;
    expect(validate(spec, spec.components.schemas.Error!, body)).toEqual([]);
    // The message and field the API gives for this code (services/api).
    const api = readRepo("services/api/src/v1/locks.ts").replace(/\s+/g, " ");
    expect(api).toContain(`"${body.code}", "${body.message}", "${body.field}"`);
  });
});

describe("guide samples state the product's numbers", () => {
  it("gives the quote's lifetime from the config", () => {
    expect(guideSample("lock-an-invoice.ts", "quote")).toContain(
      `the quote is firm for ${FACTS.quoteTtlSeconds} seconds`,
    );
  });
});

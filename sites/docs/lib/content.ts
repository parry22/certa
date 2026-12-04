/**
 * Build-time reads from the repository: the samples (shown verbatim, so what CI runs is what
 * the reader copies), the OpenAPI spec and the changelog. Pages that use these are static.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";

// Read at build time only (every page using this is static), so the server bundle needs none of it.
const repoRoot = path.join(/*turbopackIgnore: true*/ process.cwd(), "../..");
const read = (rel: string) => readFileSync(path.join(repoRoot, rel), "utf8");

export const SAMPLE_LANGS = ["curl", "typescript", "python"] as const;
export type SampleLang = (typeof SAMPLE_LANGS)[number];
const SAMPLE_FILES: Record<SampleLang, string> = {
  curl: "quickstart.sh",
  typescript: "quickstart.ts",
  python: "quickstart.py",
};

export function quickstartSamples(): Record<SampleLang, string> {
  return Object.fromEntries(
    SAMPLE_LANGS.map((l) => [l, read(`docs/samples/quickstart/${SAMPLE_FILES[l]}`)]),
  ) as Record<SampleLang, string>;
}

export const GUIDE_SAMPLES = [
  "lock-an-invoice.ts",
  "webhooks.ts",
  "webhooks.py",
  "lock-button.ts",
  "lock-button.html",
  "lock-button-react.tsx",
  "sandbox-testing.ts",
  "weekend-locks.ts",
  "payment-schedule.ts",
  "exit-early.ts",
  "window-locks.ts",
  "window-locks.py",
  "hedge-rules.ts",
] as const;
export type GuideSample = (typeof GUIDE_SAMPLES)[number];

/** A region opens with `#region <name>` and closes with `#endregion`, each in a line comment. */
const COMMENT = String.raw`(?:\/\/|#|<!--)`;
/** Kept in the file so Prettier leaves a snippet as the guide shows it; not shown. */
const PRETTIER_IGNORE = /^[ \t]*(?:\/\/ prettier-ignore|<!-- prettier-ignore -->)\n/gm;

/**
 * One `#region <name>` … `#endregion` block of a guide sample (sites/docs/samples/guides; the
 * TypeScript ones are typechecked against the SDK with the site, the others are checked by
 * test/samples.test.ts), without the markers or `prettier-ignore` lines. The markers are line
 * comments: `// #region` in TypeScript, `# #region` in Python, `<!-- #region -->` in HTML.
 * Throws on an unknown region, so a renamed one fails the build instead of showing nothing.
 */
export function guideSample(file: GuideSample, region: string): string {
  const src = read(`sites/docs/samples/guides/${file}`);
  const m = new RegExp(
    String.raw`^${COMMENT} #region ${region}(?: -->)?\n([\s\S]*?)^${COMMENT} #endregion`,
    "m",
  ).exec(src);
  if (!m) throw new Error(`samples/guides/${file} has no region "${region}"`);
  return m[1]!.replace(PRETTIER_IGNORE, "");
}

/** A whole sample file under sites/docs/samples, shown verbatim. */
export function sample(rel: string): string {
  return read(`sites/docs/samples/${rel}`);
}

export function specYaml(): string {
  return read("packages/api-spec/openapi.yaml");
}

export interface ErrorDoc {
  code: string;
  status: number;
  description: string;
}

interface CodeSchema {
  enum: string[];
  "x-enumDescriptions": Record<string, string>;
  "x-http-status": Record<string, number>;
}

/** The error codes, in the spec's order, with status and meaning from the spec itself. */
export function errorDocs(): ErrorDoc[] {
  const spec = parse(specYaml()) as {
    components: { schemas: { Error: { properties: { code: CodeSchema } } } };
  };
  const c = spec.components.schemas.Error.properties.code;
  return c.enum.map((code) => ({
    code,
    status: c["x-http-status"][code]!,
    description: c["x-enumDescriptions"][code]!,
  }));
}

export interface Release {
  version: string;
  date: string;
  items: string[];
}

/** CHANGELOG.md: "## <version> (<date>)" headings, each followed by "- " items. */
export function changelog(): Release[] {
  const out: Release[] = [];
  for (const line of read("CHANGELOG.md").split("\n")) {
    const h = /^## (\S+) \((\d{4}-\d{2}-\d{2})\)/.exec(line);
    if (h) out.push({ version: h[1]!, date: h[2]!, items: [] });
    else if (line.startsWith("- ") && out.length) out.at(-1)!.items.push(line.slice(2));
  }
  return out;
}

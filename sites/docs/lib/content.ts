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

export const GUIDE_SAMPLES = ["weekend-locks", "payment-schedule", "exit-early"] as const;
export type GuideSample = (typeof GUIDE_SAMPLES)[number];

/**
 * One `// #region <name>` … `// #endregion` block of a guide sample (sites/docs/samples/guides,
 * typechecked against the SDK with the site), without the markers. Throws on an unknown region,
 * so a renamed one fails the build instead of showing nothing.
 */
export function guideSample(file: GuideSample, region: string): string {
  const src = read(`sites/docs/samples/guides/${file}.ts`);
  const m = new RegExp(`// #region ${region}\\n([\\s\\S]*?)// #endregion`).exec(src);
  if (!m) throw new Error(`samples/guides/${file}.ts has no region "${region}"`);
  return m[1]!;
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

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const rel = join(dir, name);
    if (statSync(join(root, rel)).isDirectory()) return sources(rel);
    return /\.(tsx|ts|mdx)$/.test(name) && !/\.test\.ts$/.test(name) ? [rel] : [];
  });
}

const URL_VARS = {
  NEXT_PUBLIC_CERTA_RUNWAY_URL: "https://runway.example.test",
  NEXT_PUBLIC_CERTA_POOL_URL: "https://pool.example.test",
  NEXT_PUBLIC_CERTA_PARTNERS_URL: "https://partners.example.test",
  NEXT_PUBLIC_CERTA_DOCS_URL: "https://docs.example.test",
};

describe("call-to-action links", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("never hard-code an absolute URL or a local address in a page: they come from LINKS", () => {
    const files = [...sources("app"), ...sources("components"), ...sources("content")];
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const text = readFileSync(join(root, file), "utf8");
      // href="https://…", href={`http…`}, { href: "http…" }
      expect(text, file).not.toMatch(/href(=|:\s*)\{?["'`]https?:/);
      expect(text, file).not.toMatch(/href(=|:\s*)\{?["'`][^"'`]*(localhost|127\.0\.0\.1)/);
    }
  });

  it("point at the configured apps when the build sets NEXT_PUBLIC_CERTA_*_URL", async () => {
    for (const [k, v] of Object.entries(URL_VARS)) vi.stubEnv(k, v);
    const { LINKS, SIGNUP_URL, runwayNewLockHref } = await import("./links");
    const hrefs = [
      LINKS.runway,
      LINKS.pool,
      LINKS.partners,
      LINKS.docs,
      SIGNUP_URL,
      runwayNewLockHref(1000n, 86_400),
    ];
    for (const href of hrefs) {
      expect(href).toMatch(/^https:\/\/[a-z]+\.example\.test(\/|$)/);
      expect(href).not.toMatch(/localhost|127\.0\.0\.1/);
    }
  });
});

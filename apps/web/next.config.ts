import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import createMDX from "@next/mdx";
import type { NextConfig } from "next";

const repoRoot = path.join(import.meta.dirname, "../..");

// One .env for the whole repo: Next only reads .env files from the app directory, so
// copy the app-relevant values (CERTA_*, NEXT_PUBLIC_*) from the root one. Nothing else
// (for example DEPLOYER_PRIVATE_KEY) enters the app's process. Values already set in the
// environment win, and only NEXT_PUBLIC_* values ever reach the browser bundle.
const rootEnv = path.join(repoRoot, ".env");
if (existsSync(rootEnv)) {
  for (const [key, value] of Object.entries(parseEnv(readFileSync(rootEnv, "utf8")))) {
    if (/^(CERTA_|NEXT_PUBLIC_)/.test(key) && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // A self-contained server for the Coolify container (W14, deploy/Dockerfile target `web`).
  // `next start` still serves the build for Playwright and Lighthouse; it only logs a warning.
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  // W6: the first redesign's pages moved; old links keep working (308).
  async redirects() {
    return [
      { source: "/hedging", destination: "/crypto-companies", permanent: true },
      { source: "/treasury", destination: "/platforms", permanent: true },
      {
        source: "/blog/how-certa-hedges-your-lock",
        destination: "/blog/how-weaveos-hedges-your-lock",
        permanent: true,
      },
    ];
  },
};

// Blog posts are MDX files imported by app/blog (W12); no MDX pages.
const withMDX = createMDX({ extension: /\.mdx$/ });

export default withMDX(nextConfig);

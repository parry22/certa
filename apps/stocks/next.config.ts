import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type { NextConfig } from "next";

const repoRoot = path.join(import.meta.dirname, "../..");

// Local development only: the demo's server values (STOCKS_*, CDP_*, X402_*, MINIAPP_*) live in the repo's
// git-ignored .env.base-sepolia. On Vercel they are encrypted project variables. Nothing
// here is NEXT_PUBLIC_, so none of it reaches the browser bundle. Values already set in the
// environment win.
const localEnv = path.join(repoRoot, ".env.base-sepolia");
if (existsSync(localEnv)) {
  for (const [key, value] of Object.entries(parseEnv(readFileSync(localEnv, "utf8")))) {
    if (
      /^(STOCKS_|CDP_|NEXT_PUBLIC_BUILDER_CODE$|X402_|MINIAPP_)/.test(key) &&
      process.env[key] === undefined
    ) {
      process.env[key] = value;
    }
  }
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { root: repoRoot },
};

export default nextConfig;

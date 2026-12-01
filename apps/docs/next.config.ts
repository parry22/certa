import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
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
  turbopack: { root: repoRoot },
};

export default nextConfig;

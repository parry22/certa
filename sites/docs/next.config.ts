import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type { NextConfig } from "next";

const repoRoot = path.join(import.meta.dirname, "../..");

// The docs read NEXT_PUBLIC_* and CERTA_* values from the repo's one .env (see apps/docs).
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
  // A self-contained server for the Coolify container (see deploy/).
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  // Fewer build workers where memory is capped (the VPS image build sets NEXT_BUILD_CPUS=1):
  // Next starts one per host CPU, and each holds its own copy of the pages being rendered.
  ...(process.env.NEXT_BUILD_CPUS
    ? { experimental: { cpus: Number(process.env.NEXT_BUILD_CPUS) } }
    : {}),
};

export default nextConfig;

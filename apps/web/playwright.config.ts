import { defineConfig, devices } from "@playwright/test";

// Browser checks on the production build: run `pnpm build` first. Playwright starts
// `next start` on its own port and stops it when the run ends. Set SITE_URL to test a
// server that is already running instead.
const port = Number(process.env.SITE_PORT ?? 3105);
const external = process.env.SITE_URL;

export default defineConfig({
  testDir: "tests",
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: external ?? `http://127.0.0.1:${port}` },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: external
    ? undefined
    : {
        command: `pnpm exec next start --port ${port} --hostname 127.0.0.1`,
        url: `http://127.0.0.1:${port}/`,
        reuseExistingServer: false,
        timeout: 60_000,
        // No API in this run: the calculators must show their labelled fallback.
        env: { CERTA_API_URL: "http://127.0.0.1:9", CERTA_SITE_API_KEY: "" },
      },
});

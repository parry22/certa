import { defineConfig } from "vitest/config";

// tests/*.spec.ts are Playwright browser checks (pnpm test:a11y), not unit tests.
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });

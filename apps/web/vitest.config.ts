import { defineConfig } from "vitest/config";

// Unit tests only; the browser checks in tests/ run under Playwright (pnpm test:a11y).
export default defineConfig({
  test: {
    include: ["lib/**/*.test.ts", "app/**/*.test.ts"],
  },
});

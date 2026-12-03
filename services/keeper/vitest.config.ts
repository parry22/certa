import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The keeper suites share one Postgres with the other services' suites; under a
    // parallel run their set-up can take well over the 10-second default.
    hookTimeout: 60_000,
    testTimeout: 60_000,
  },
});

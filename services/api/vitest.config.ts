import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The /v1 suites share one Postgres and each compiles the OpenAPI validators in its
    // set-up; under a parallel run that set-up can take well over the 10-second default.
    hookTimeout: 60_000,
    testTimeout: 60_000,
  },
});

import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { runHealthChecks } from "./index.js";

const config = loadConfig({ DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" });

describe("runHealthChecks", () => {
  it("is ok when every check passes", async () => {
    const r = await runHealthChecks("api", config, {
      db: async () => true,
      redis: async () => true,
    });
    expect(r).toMatchObject({ status: "ok", service: "api", env: "local", productName: "Certa" });
  });

  it("is degraded when a check fails or throws", async () => {
    const r = await runHealthChecks("api", config, {
      db: async () => false,
      redis: async () => {
        throw new Error("boom");
      },
    });
    expect(r.status).toBe("degraded");
    expect(r.checks).toEqual({ db: "fail", redis: "fail" });
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

describe("hero calls to action (W3, D3)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("are the brief's three paths, each with its own cta value and the configured app URL", async () => {
    vi.stubEnv("NEXT_PUBLIC_CERTA_RUNWAY_URL", "https://runway.example.test/");
    vi.stubEnv("NEXT_PUBLIC_CERTA_DOCS_URL", "https://docs.example.test");
    vi.stubEnv("NEXT_PUBLIC_CERTA_POOL_URL", "https://pool.example.test");
    const { heroCtas } = await import("./hero");
    expect(heroCtas()).toEqual([
      {
        cta: "hero_lock_runway",
        href: "https://runway.example.test/new",
        label: "Lock your runway",
      },
      {
        cta: "hero_sandbox_key",
        href: "https://docs.example.test/signup",
        label: "Get a sandbox key",
      },
      {
        cta: "hero_pool_waitlist",
        href: "https://pool.example.test/#waitlist",
        label: "Join the pool waitlist",
      },
    ]);
  });

  it("leave Book a demo to the header and the final call to action", async () => {
    const { heroCtas } = await import("./hero");
    const ctas = heroCtas();
    expect(ctas.map((c) => c.label)).not.toContain("Book a demo");
    expect(new Set(ctas.map((c) => c.cta)).size).toBe(3);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

describe("hero calls to action", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("are two paths, each with its own cta value and the configured app URL", async () => {
    vi.stubEnv("NEXT_PUBLIC_CERTA_RUNWAY_URL", "https://runway.example.test/");
    vi.stubEnv("NEXT_PUBLIC_CERTA_DOCS_URL", "https://docs.example.test");
    vi.stubEnv("NEXT_PUBLIC_CERTA_PARTNERS_URL", "https://partners.example.test");
    const { heroCtas } = await import("./hero");
    expect(heroCtas()).toEqual([
      {
        cta: "hero_lock_runway",
        href: "https://runway.example.test/new",
        label: "Lock a rate",
      },
      {
        cta: "hero_sandbox_key",
        href: "https://partners.example.test/sign-in?next=%2Fkeys",
        label: "Get API keys",
      },
    ]);
  });

  it("leave Book a demo to the header and the final call to action", async () => {
    const { heroCtas } = await import("./hero");
    const ctas = heroCtas();
    expect(ctas.map((c) => c.label)).not.toContain("Book a demo");
    expect(new Set(ctas.map((c) => c.cta)).size).toBe(2);
  });
});

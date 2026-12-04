import { describe, expect, it } from "vitest";
import { configuredUrl, factsEnv, isHosted, MissingSettingError } from "../lib/hosting";

describe("configuredUrl", () => {
  it("uses the setting, without trailing slashes", () => {
    expect(
      configuredUrl("CERTA_API_URL", " https://api.example.com// ", "http://localhost:4000", true),
    ).toBe("https://api.example.com");
  });

  it("falls back to the local port only on a developer's machine", () => {
    expect(configuredUrl("CERTA_API_URL", undefined, "http://localhost:4000", false)).toBe(
      "http://localhost:4000",
    );
    expect(configuredUrl("CERTA_API_URL", "  ", "http://localhost:4000", false)).toBe(
      "http://localhost:4000",
    );
  });

  it("refuses to point a hosted dashboard at localhost", () => {
    for (const v of [undefined, "", "   "]) {
      expect(() => configuredUrl("CERTA_API_URL", v, "http://localhost:4000", true)).toThrow(
        MissingSettingError,
      );
    }
    expect(() =>
      configuredUrl("NEXT_PUBLIC_CERTA_PARTNERS_URL", undefined, "http://localhost:3003", true),
    ).toThrow(/NEXT_PUBLIC_CERTA_PARTNERS_URL is not set/);
  });
});

describe("isHosted and factsEnv", () => {
  it("reads Vercel's VERCEL variable", () => {
    expect(isHosted({ VERCEL: "1" })).toBe(true);
    expect(isHosted({})).toBe(false);
    expect(isHosted({ VERCEL: "" })).toBe(false);
  });

  it("takes CERTA_ENV, else the sandbox when hosted, else local", () => {
    expect(factsEnv({ CERTA_ENV: "staging", VERCEL: "1" })).toBe("staging");
    expect(factsEnv({ VERCEL: "1" })).toBe("sandbox");
    expect(factsEnv({ VERCEL: "1", CERTA_ENV: " " })).toBe("sandbox");
    expect(factsEnv({})).toBe("local");
  });
});

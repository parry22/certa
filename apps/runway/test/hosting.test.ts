import { describe, expect, it } from "vitest";
import { configEnv, configuredUrl, isHosted, MissingSettingError } from "../lib/hosting";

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

  it("refuses to point the hosted app, or Google's redirect, at localhost", () => {
    for (const v of [undefined, "", "   "]) {
      expect(() => configuredUrl("CERTA_API_URL", v, "http://localhost:4000", true)).toThrow(
        MissingSettingError,
      );
    }
    expect(() =>
      configuredUrl("NEXT_PUBLIC_CERTA_RUNWAY_URL", undefined, "http://localhost:3001", true),
    ).toThrow(/NEXT_PUBLIC_CERTA_RUNWAY_URL is not set/);
  });
});

describe("configEnv", () => {
  it("keeps an explicit CERTA_ENV", () => {
    expect(configEnv({ CERTA_ENV: "staging", VERCEL: "1" })).toBe("staging");
    expect(configEnv({ CERTA_ENV: " local " })).toBe("local");
  });

  it("reads the sandbox (Arc testnet) when hosted without CERTA_ENV, local otherwise", () => {
    expect(configEnv({ VERCEL: "1" })).toBe("sandbox");
    expect(configEnv({ VERCEL: "1", CERTA_ENV: "" })).toBe("sandbox");
    expect(configEnv({})).toBe("local");
  });
});

describe("isHosted", () => {
  it("is Vercel's VERCEL variable", () => {
    expect(isHosted({ VERCEL: "1" })).toBe(true);
    expect(isHosted({ VERCEL: "" })).toBe(false);
    expect(isHosted({})).toBe(false);
  });
});

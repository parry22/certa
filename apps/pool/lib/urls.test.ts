import { describe, expect, it } from "vitest";
import { apiBaseUrl, siteUrl } from "./urls";

describe("siteUrl and apiBaseUrl", () => {
  it("use the configured URL without trailing slashes", () => {
    const env = {
      NODE_ENV: "production",
      NEXT_PUBLIC_CERTA_WEB_URL: " https://certa.example/ ",
      CERTA_API_URL: "https://sandbox-api.certa.example//",
    };
    expect(siteUrl(env)).toBe("https://certa.example");
    expect(apiBaseUrl(env)).toBe("https://sandbox-api.certa.example");
  });

  it("fall back to localhost only in development", () => {
    expect(siteUrl({ NODE_ENV: "development" })).toBe("http://localhost:3000");
    expect(apiBaseUrl({})).toBe("http://localhost:4000");
  });

  it("never point a hosted build at localhost", () => {
    expect(siteUrl({ NODE_ENV: "production" })).toBeNull();
    expect(apiBaseUrl({ NODE_ENV: "production" })).toBeNull();
    // An empty value (KEY= in an env file) is unset, not a relative link.
    expect(siteUrl({ NODE_ENV: "production", NEXT_PUBLIC_CERTA_WEB_URL: "" })).toBeNull();
    expect(apiBaseUrl({ NODE_ENV: "production", CERTA_API_URL: "  " })).toBeNull();
  });
});

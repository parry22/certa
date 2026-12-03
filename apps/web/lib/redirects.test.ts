import {
  getRedirectUrl,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("redirects (W6)", () => {
  it.each([
    ["/hedging", "/crypto-companies"],
    ["/treasury", "/platforms"],
  ])("%s moves permanently to %s", async (from, to) => {
    const res = await unstable_getResponseFromNextConfig({
      url: `https://site.test${from}`,
      nextConfig,
    });
    expect(res.status).toBe(308);
    expect(getRedirectUrl(res)).toBe(`https://site.test${to}`);
  });

  it("leaves the new pages alone", async () => {
    for (const path of ["/crypto-companies", "/platforms", "/pool"]) {
      const res = await unstable_getResponseFromNextConfig({
        url: `https://site.test${path}`,
        nextConfig,
      });
      expect(getRedirectUrl(res), path).toBeNull();
    }
  });
});

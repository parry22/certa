import { afterEach, describe, expect, it, vi } from "vitest";
import { track, umamiScript } from "../lib/analytics";

const g = globalThis as { window?: { umami?: { track: (...a: unknown[]) => unknown } } };

afterEach(() => {
  delete g.window;
});

describe("docs analytics (W10)", () => {
  it("track is a no-op without Umami", () => {
    expect(() => track("signup_started")).not.toThrow();
    g.window = {};
    expect(() => track("sandbox_key_created")).not.toThrow();
  });

  it("track sends the event when Umami is loaded", () => {
    const spy = vi.fn();
    g.window = { umami: { track: spy } };
    track("signup_started");
    expect(spy).toHaveBeenCalledWith("signup_started", undefined);
  });

  it("loads the script only with a source and a website id, preferring the docs' own id", () => {
    const src = "https://a.test/script.js";
    expect(umamiScript({})).toBeNull();
    expect(umamiScript({ NEXT_PUBLIC_UMAMI_SRC: src })).toBeNull();
    expect(
      umamiScript({ NEXT_PUBLIC_UMAMI_SRC: src, NEXT_PUBLIC_UMAMI_WEBSITE_ID: "site" }),
    ).toEqual({ src, websiteId: "site" });
    expect(
      umamiScript({
        NEXT_PUBLIC_UMAMI_SRC: src,
        NEXT_PUBLIC_UMAMI_WEBSITE_ID: "site",
        NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID: "docs",
      }),
    ).toEqual({ src, websiteId: "docs" });
  });
});

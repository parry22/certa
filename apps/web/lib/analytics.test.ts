import { afterEach, describe, expect, it, vi } from "vitest";
import { track, umamiScript } from "./analytics";

const g = globalThis as { window?: { umami?: { track: (...a: unknown[]) => unknown } } };

afterEach(() => {
  delete g.window;
});

describe("track (W10)", () => {
  it("does nothing on the server", () => {
    expect(() => track("calculator_used")).not.toThrow();
  });

  it("does nothing in a browser without Umami", () => {
    g.window = {};
    expect(() => track("cta_clicked", { cta: "hero_lock_runway" })).not.toThrow();
  });

  it("never throws when Umami does", () => {
    g.window = {
      umami: {
        track: () => {
          throw new Error("blocked");
        },
      },
    };
    expect(() => track("calculator_used")).not.toThrow();
  });

  it("sends the event and its properties when Umami is loaded", () => {
    const spy = vi.fn();
    g.window = { umami: { track: spy } };
    track("cta_clicked", { cta: "hero_sandbox_key" });
    track("calculator_used");
    expect(spy.mock.calls).toEqual([
      ["cta_clicked", { cta: "hero_sandbox_key" }],
      ["calculator_used", undefined],
    ]);
  });
});

describe("umamiScript", () => {
  it("loads only when both variables are set", () => {
    expect(umamiScript({})).toBeNull();
    expect(umamiScript({ NEXT_PUBLIC_UMAMI_SRC: "https://a.test/script.js" })).toBeNull();
    expect(umamiScript({ NEXT_PUBLIC_UMAMI_WEBSITE_ID: "id" })).toBeNull();
    expect(
      umamiScript({ NEXT_PUBLIC_UMAMI_SRC: " ", NEXT_PUBLIC_UMAMI_WEBSITE_ID: "id" }),
    ).toBeNull();
    expect(
      umamiScript({
        NEXT_PUBLIC_UMAMI_SRC: "https://a.test/script.js",
        NEXT_PUBLIC_UMAMI_WEBSITE_ID: "id",
      }),
    ).toEqual({ src: "https://a.test/script.js", websiteId: "id" });
  });
});

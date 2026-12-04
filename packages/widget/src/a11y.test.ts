// @vitest-environment happy-dom
// Structural accessibility rules (names, roles, ARIA, landmarks) in a fake DOM. Colour contrast
// needs real layout, so tests/a11y.spec.ts runs axe again in Chromium with Playwright.
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type WeaveOSLockButton, defineLockButton } from "./element.js";

const quote = {
  id: "q1",
  rate: "0.918",
  deliverAmount: "10000000",
  receiveAmount: "9180000",
  fee: "20000",
  partnerMarkup: "0",
  deposit: "500000",
  maturity: "2026-12-10T12:00:00.000Z",
  expiresAt: new Date(Date.now() + 30_000).toISOString(),
  side: "sell_base",
};

async function audit(el: WeaveOSLockButton) {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  const res = await axe.run(el, {
    rules: { "color-contrast": { enabled: false } },
    resultTypes: ["violations"],
  });
  return res.violations.map((v) => `${v.id}: ${v.help}`);
}

describe("accessibility (axe, structural rules)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  for (const [name, response] of [
    ["quote", () => new Response(JSON.stringify(quote), { status: 201 })],
    ["error", () => new Response(JSON.stringify({ code: "X", message: "Nope" }), { status: 422 })],
  ] as const) {
    it(`has no violations in the ${name} state`, async () => {
      defineLockButton();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response()),
      );
      document.documentElement.lang = "en";
      const el = document.createElement("weaveos-lock-button") as WeaveOSLockButton;
      for (const [k, v] of Object.entries({
        "api-url": "https://api.test",
        token: "ct_test_abc",
        "customer-id": "c1",
        amount: "10000000",
        "terms-url": "https://t.test",
      })) {
        el.setAttribute(k, v);
      }
      document.body.append(el);
      expect(await audit(el)).toEqual([]);
    });
  }
});

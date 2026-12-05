// The script-tag bundle in real Chromium, checked by axe with every rule on (colour contrast
// included), in light and dark themes. Run `pnpm build` first. The API is mocked by routing.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const bundle = readFileSync(
  fileURLToPath(new URL("../dist/weaveos-widget.js", import.meta.url)),
  "utf8",
);
const axeSource = readFileSync(fileURLToPath(import.meta.resolve("axe-core/axe.min.js")), "utf8");

const quote = {
  id: "q1",
  rate: "0.918",
  deliverAmount: "10000000",
  receiveAmount: "9180000",
  fee: "20000",
  partnerMarkup: "0",
  deposit: "500000",
  maturity: "2026-12-10T12:00:00.000Z",
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  side: "sell_base",
};

for (const theme of ["light", "dark"] as const) {
  for (const state of ["quote", "error"] as const) {
    test(`${theme} theme, ${state} state: no axe violations`, async ({ page }) => {
      await page.route("https://api.test/**", (route) =>
        state === "quote"
          ? route.fulfill({ status: 201, json: quote })
          : route.fulfill({
              status: 422,
              json: { code: "KYB_REQUIRED", message: "Finish KYB first." },
            }),
      );
      await page.setContent(`<!doctype html><html lang="en"><head><title>Checkout</title></head>
        <body style="background:${theme === "dark" ? "#15181f" : "#ffffff"}; color:${theme === "dark" ? "#f5f6f8" : "#15181f"}">
        <main><h1>Checkout</h1>
        <weaveos-lock-button api-url="https://api.test" token="ct_test_abc" customer-id="c1"
          amount="10000000" theme="${theme}" terms-url="https://example.com/terms"></weaveos-lock-button>
        </main></body></html>`);
      await page.addScriptTag({ content: bundle });
      await expect(page.locator("weaveos-lock-button button")).toBeVisible();
      await page.addScriptTag({ content: axeSource });
      const violations = await page.evaluate(async () => {
        const axe = (
          window as unknown as {
            axe: { run: (n: Node) => Promise<{ violations: { id: string; help: string }[] }> };
          }
        ).axe;
        const r = await axe.run(document);
        return r.violations.map((v) => `${v.id}: ${v.help}`);
      });
      expect(violations).toEqual([]);
    });
  }
}

test("keyboard: Tab reaches the button and Enter locks", async ({ page }) => {
  let locked = false;
  await page.route("https://api.test/v1/quotes", (route) =>
    route.fulfill({ status: 201, json: quote }),
  );
  await page.route("https://api.test/v1/locks", (route) => {
    locked = true;
    return route.fulfill({
      status: 201,
      json: {
        id: "l1",
        status: "pending",
        maturity: quote.maturity,
        receiveAmount: "9180000",
        deliverAmount: "10000000",
        rate: "0.918",
        fee: "20000",
        transactions: [],
        submitted: [],
      },
    });
  });
  await page.setContent(`<!doctype html><html lang="en"><body><weaveos-lock-button api-url="https://api.test"
    token="ct_test_abc" customer-id="c1" amount="10000000"></weaveos-lock-button></body></html>`);
  await page.addScriptTag({ content: bundle });
  await expect(page.locator("weaveos-lock-button button")).toHaveText("Lock rate");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator("weaveos-lock-button")).toContainText("Rate locked");
  expect(locked).toBe(true);
});

test("keyboard: focus stays on Lock rate through a re-quote", async ({ page }) => {
  // A fake clock makes the 30-second quote run out at once instead of after 28 s of waiting.
  const start = Date.parse("2026-12-03T10:00:00.000Z");
  await page.clock.install({ time: start });
  let served = 0;
  await page.route("https://api.test/v1/quotes", (route) => {
    served += 1;
    return route.fulfill({
      status: 201,
      json: {
        ...quote,
        id: `q${served}`,
        receiveAmount: String(9_180_000 + (served - 1) * 10_000),
        expiresAt: new Date(start + served * 30_000).toISOString(),
      },
    });
  });
  await page.setContent(`<!doctype html><html lang="en"><body><weaveos-lock-button api-url="https://api.test"
    token="ct_test_abc" customer-id="c1" amount="10000000"></weaveos-lock-button></body></html>`);
  await page.addScriptTag({ content: bundle });
  const host = page.locator("weaveos-lock-button");
  await expect(host.locator("button")).toHaveText("Lock rate");
  await page.keyboard.press("Tab");
  const focusedPart = () =>
    page.evaluate(() => {
      const el = document.querySelector("weaveos-lock-button")!;
      const inner = el.shadowRoot!.activeElement;
      const w = window as unknown as { __lockButton?: Element };
      return {
        host: document.activeElement === el,
        text: inner?.textContent ?? null,
        same: w.__lockButton === undefined || w.__lockButton === inner,
      };
    });
  expect(await focusedPart()).toEqual({ host: true, text: "Lock rate", same: true });
  await page.evaluate(() => {
    const w = window as unknown as { __lockButton?: Element | null };
    w.__lockButton = document.querySelector("weaveos-lock-button")!.shadowRoot!.activeElement;
  });

  await page.clock.fastForward(29_000);
  await expect(host.locator(".amount")).toHaveText("9.19 EURC");
  expect(served).toBe(2);
  expect(await focusedPart()).toEqual({ host: true, text: "Lock rate", same: true });
});

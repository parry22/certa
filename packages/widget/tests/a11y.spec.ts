// The script-tag bundle in real Chromium, checked by axe with every rule on (colour contrast
// included), in light and dark themes. Run `pnpm build` first. The API is mocked by routing.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const bundle = readFileSync(
  fileURLToPath(new URL("../dist/certa-widget.js", import.meta.url)),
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
        <certa-lock-button api-url="https://api.test" token="ct_test_abc" customer-id="c1"
          amount="10000000" theme="${theme}" terms-url="https://example.com/terms"></certa-lock-button>
        </main></body></html>`);
      await page.addScriptTag({ content: bundle });
      await expect(page.locator("certa-lock-button button")).toBeVisible();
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
  await page.setContent(`<!doctype html><html lang="en"><body><certa-lock-button api-url="https://api.test"
    token="ct_test_abc" customer-id="c1" amount="10000000"></certa-lock-button></body></html>`);
  await page.addScriptTag({ content: bundle });
  await expect(page.locator("certa-lock-button button")).toHaveText("Lock rate");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator("certa-lock-button")).toContainText("Rate locked");
  expect(locked).toBe(true);
});

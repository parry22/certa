// Every page of the production build in real Chromium, checked by axe with every rule on
// (colour contrast included), on desktop and phone widths. Also checks that internal links
// and anchors resolve, and that the background video respects reduced motion.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { POSTS } from "../content/blog/posts";

const axeSource = readFileSync(fileURLToPath(import.meta.resolve("axe-core/axe.min.js")), "utf8");

const PAGES = [
  "/",
  "/crypto-companies",
  "/agencies",
  "/platforms",
  "/pool",
  "/pricing",
  "/security",
  "/legal",
  "/blog",
  "/demo",
  "/demo?kind=pool",
];

async function axeViolations(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (n: Node) => Promise<{
            violations: { id: string; help: string; nodes: { target: string[] }[] }[];
          }>;
        };
      }
    ).axe;
    const r = await axe.run(document);
    return r.violations.map(
      (v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`,
    );
  });
}

for (const width of [1280, 390] as const) {
  for (const path of PAGES) {
    test(`${path} at ${width}px: no axe violations`, async ({ page }) => {
      // Reduced motion shows the scroll-reveal content at full opacity, so axe can check it.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      await expect(page.locator("h1")).toHaveCount(1);
      expect(await axeViolations(page)).toEqual([]);
    });
  }
}

test("internal links and anchors resolve", async ({ page, request }) => {
  const seen = new Set<string>();
  for (const path of PAGES) {
    await page.goto(path);
    const hrefs = await page.$$eval("a[href]", (as) => as.map((a) => a.getAttribute("href")!));
    for (const href of hrefs) {
      if (!href.startsWith("/") || seen.has(href)) continue;
      seen.add(href);
      const [target, hash] = href.split("#");
      const res = await request.get(target || "/");
      expect(res.status(), href).toBe(200);
      if (hash) expect(await res.text(), href).toContain(`id="${hash}"`);
    }
  }
  expect(seen.size).toBeGreaterThan(5);
});

// The app and docs URLs are inlined at build time. When this run's environment carries them
// (CI sets them for the build and this run alike), no rendered link may fall back to a
// development address.
const PUBLIC_URL_VARS = [
  "NEXT_PUBLIC_CERTA_RUNWAY_URL",
  "NEXT_PUBLIC_CERTA_POOL_URL",
  "NEXT_PUBLIC_CERTA_PARTNERS_URL",
  "NEXT_PUBLIC_CERTA_DOCS_URL",
] as const;

test("no rendered link points at a local address when the app URLs are set", async ({ page }) => {
  test.skip(
    PUBLIC_URL_VARS.some((k) => !process.env[k]),
    `set ${PUBLIC_URL_VARS.join(", ")} for the build and this run`,
  );
  for (const path of PAGES) {
    await page.goto(path);
    const hrefs = await page.$$eval("a[href]", (as) => as.map((a) => a.getAttribute("href")!));
    for (const href of hrefs) {
      expect(href, `${path}: ${href}`).not.toMatch(/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/);
    }
  }
});

test("old paths redirect permanently to the moved pages", async ({ request }) => {
  for (const [from, to] of [
    ["/hedging", "/crypto-companies"],
    ["/treasury", "/platforms"],
  ] as const) {
    const res = await request.get(from, { maxRedirects: 0 });
    expect(res.status(), from).toBe(308);
    expect(new URL(res.headers()["location"]!, "http://x").pathname, from).toBe(to);
  }
});

test("draft blog posts are hidden in the production build", async ({ page, request }) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const post of POSTS) {
    const status = (await request.get(`/blog/${post.slug}`)).status();
    expect(status, post.slug).toBe(post.published ? 200 : 404);
    expect(sitemap.includes(`/blog/${post.slug}`), post.slug).toBe(post.published);
  }
  if (!POSTS.some((p) => p.published)) {
    await page.goto("/blog");
    await expect(page.locator("main")).toContainText("No posts yet");
  }
});

test("calculators show fee, deposit, maturity date and counterparty, labelled when the API is down", async ({
  page,
}) => {
  for (const path of ["/", "/pricing"]) {
    await page.goto(path);
    const body = page.locator("main");
    await expect(body).toContainText("Counterparty");
    await expect(body).toContainText("(testnet)");
    await expect(body).toContainText("Maturity Date");
    await expect(body).toContainText("indicative, API unavailable, before forward points");
  }
  await page.goto("/");
  const lock = page.getByRole("link", { name: /Lock this rate/ });
  await expect(lock).toHaveAttribute(
    "href",
    /\/new\?amount=25000&tenorSeconds=172800&side=sell_base$/,
  );
});

test("the background video does not play or preload with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const video = page.locator("video");
  await video.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  expect(await video.getAttribute("preload")).toBe("none");
  expect(await video.getAttribute("autoplay")).toBeNull();
});

import { describe, expect, it } from "vitest";
import { alerterFromEnv } from "./alerts.js";

describe("alerts", () => {
  function setup(env: Record<string, string>) {
    const mails: Array<{ to: string; subject: string; text: string }> = [];
    const posts: Array<{ url: string; text: string }> = [];
    const logged: string[] = [];
    const alerter = alerterFromEnv(env, {
      email: { send: async (m) => (mails.push(m), { id: String(mails.length) }) },
      environment: "sandbox",
      log: (msg) => logged.push(msg),
      fetch: (async (url: string, init: { body: string }) => {
        posts.push({ url, text: JSON.parse(init.body).text as string });
        return new Response(null, { status: url.endsWith("/down") ? 500 : 200 });
      }) as unknown as typeof fetch,
    });
    return { alerter, mails, posts, logged };
  }

  it("reads the channels from the environment and sends a notice to each, without a page", async () => {
    const { alerter, mails, posts } = setup({
      ALERT_EMAIL_TO: " ops@example.com, , cto@example.com",
      SLACK_WEBHOOK_URL: "https://hooks.slack.test/a",
      SLACK_ONCALL_GROUP: "S0123ABC",
    });
    await alerter.notice("Sandbox faucet low on test USDC", "Top it up.");
    expect(mails.map((m) => [m.to, m.subject])).toEqual([
      ["ops@example.com", "[sandbox] Sandbox faucet low on test USDC"],
      ["cto@example.com", "[sandbox] Sandbox faucet low on test USDC"],
    ]);
    // A notice never mentions the on-call group (that is for hard breaches).
    expect(posts).toEqual([
      {
        url: "https://hooks.slack.test/a",
        text: "*[sandbox] Sandbox faucet low on test USDC*\nTop it up.",
      },
    ]);
  });

  it("sends nothing on channels left empty, and logs a failed one", async () => {
    const off = setup({});
    await off.alerter.notice("x", "y");
    expect([off.mails, off.posts]).toEqual([[], []]);

    const down = setup({ SLACK_WEBHOOK_URL: "https://hooks.slack.test/down" });
    await down.alerter.notice("x", "y");
    expect(down.logged).toEqual(["Slack alert failed"]);
  });
});

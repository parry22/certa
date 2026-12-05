import { describe, expect, it } from "vitest";
import { sign } from "@certa/platform";
import { constructEvent, verifyWebhook } from "./index.js";

const body = JSON.stringify({ id: "e1", type: "lock.settled", data: { id: "l1" } });
const at = new Date("2026-12-03T10:00:00Z");

describe("webhook signatures", () => {
  it("accepts what WeaveOS signs, within 5 minutes, with either secret during a rotation", async () => {
    const header = sign(["whsec_old", "whsec_new"], body, at);
    expect(await verifyWebhook(body, header, "whsec_new", { now: at })).toBe(true);
    expect(await verifyWebhook(body, header, "whsec_old", { now: at })).toBe(true);
    const later = new Date(at.getTime() + 299_000);
    expect(await verifyWebhook(body, header, ["whsec_x", "whsec_new"], { now: later })).toBe(true);
    expect(await constructEvent(body, header, "whsec_new", { now: at })).toMatchObject({
      id: "e1",
    });
  });

  it("refuses a wrong secret, a changed body, a stale or missing header", async () => {
    const header = sign(["whsec_a"], body, at);
    expect(await verifyWebhook(body, header, "whsec_b", { now: at })).toBe(false);
    expect(await verifyWebhook(body + " ", header, "whsec_a", { now: at })).toBe(false);
    const late = new Date(at.getTime() + 301_000);
    expect(await verifyWebhook(body, header, "whsec_a", { now: late })).toBe(false);
    expect(await verifyWebhook(body, undefined, "whsec_a", { now: at })).toBe(false);
    expect(await verifyWebhook(body, "v1=abc", "whsec_a", { now: at })).toBe(false);
    await expect(constructEvent(body, header, "whsec_b", { now: at })).rejects.toThrow(/signature/);
  });
});

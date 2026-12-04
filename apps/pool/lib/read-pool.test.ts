import { describe, expect, it } from "vitest";
import { firstLineNoUrls } from "./read-pool";

describe("firstLineNoUrls", () => {
  it("keeps only the first line and hides every URL (an RPC URL may carry a key)", () => {
    const msg =
      "HTTP request failed at https://arc-testnet.provider.example/v2/SECRETKEY?x=1.\n\nURL: https://arc-testnet.provider.example/v2/SECRETKEY";
    const out = firstLineNoUrls(msg);
    expect(out).toBe("HTTP request failed at <url>");
    expect(out).not.toContain("SECRETKEY");
  });

  it("leaves a message without URLs alone", () => {
    expect(firstLineNoUrls("The request took too long to respond.\nDetails")).toBe(
      "The request took too long to respond.",
    );
  });
});

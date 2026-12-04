import { describe, expect, it } from "vitest";
import { stringToHex } from "viem";
import { explainRevert } from "./errors";

describe("explainRevert", () => {
  it("names the risk limit hit", () => {
    expect(explainRevert("LimitExceeded", [stringToHex("PER_LOCK", { size: 32 }), 1n, 0n])).toBe(
      "That is over a risk limit (PER_LOCK). Try a smaller amount.",
    );
  });

  it("explains oracle refusals in market terms", () => {
    expect(explainRevert("StalePrice")).toMatch(/out of date/);
    expect(explainRevert("PricesDisagree")).toMatch(/disagree by more than 3%/);
  });

  it("falls back to the error's name", () => {
    expect(explainRevert("Mystery")).toBe("The contract refused: Mystery.");
  });
});

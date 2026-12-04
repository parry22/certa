import { describe, expect, it } from "vitest";
import { stringToHex } from "viem";
import { stockLockManagerAbi } from "@certa/stock-locks";
import { BaseError, encodeErrorResult } from "viem";
import { decodeRevert, explainRevert } from "./errors";

describe("explainRevert", () => {
  it("names the risk limit hit", () => {
    expect(explainRevert("LimitExceeded", [stringToHex("PER_LOCK", { size: 32 }), 1n, 0n])).toBe(
      "That is over a risk limit (PER_LOCK). Try a smaller amount.",
    );
  });

  it("explains oracle refusals in market terms", () => {
    expect(explainRevert("StalePrice")).toMatch(/too old/);
    expect(explainRevert("OraclePaused")).toMatch(/corporate action/);
  });

  it("falls back to the error's name", () => {
    expect(explainRevert("Mystery")).toBe("The contract refused: Mystery.");
  });
});

describe("decodeRevert", () => {
  it("decodes raw revert data from a failed call", () => {
    const data = encodeErrorResult({
      abi: stockLockManagerAbi,
      errorName: "NotKybApproved",
      args: ["0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"],
    });
    const err = new BaseError("call reverted", { cause: Object.assign(new Error("x"), { data }) });
    expect(decodeRevert(err)).toMatch(/not approved for Stock Locks/);
  });
});

import { describe, expect, it } from "vitest";
import {
  BaseError,
  ChainMismatchError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  encodeErrorResult,
} from "viem";
import { poolAbi } from "./abi";
import { explainError, explainRevert } from "./errors";

describe("explainError", () => {
  it("says plainly when the signature was declined", () => {
    const err = new UserRejectedRequestError(new Error("User rejected the request."));
    expect(explainError(err)).toMatch(/declined/);
    expect(explainError({ code: 4001, message: "rejected" })).toMatch(/declined/);
  });

  it("decodes the pool's custom errors", () => {
    const data = encodeErrorResult({
      abi: poolAbi,
      errorName: "UtilisationCapReached",
      args: [2_000_000n, 1_500_000n],
    });
    const revert = new ContractFunctionRevertedError({
      abi: poolAbi,
      data,
      functionName: "claim",
    });
    const wrapped = new BaseError("call failed", { cause: revert });
    expect(explainError(wrapped)).toBe(
      "Paying $2.00 would push pool utilisation over its cap. Up to $1.50 can leave now; claim part, or wait for locks to settle.",
    );
  });

  it("names the configured network on a chain mismatch", () => {
    const err = new ChainMismatchError({
      chain: { id: 5042, name: "Arc" } as never,
      currentChainId: 1,
    });
    expect(explainError(err, "Arc")).toBe(
      "Your wallet is on another network. Switch to Arc and try again.",
    );
  });

  it("explains the notice period", () => {
    expect(explainRevert("UseRequestRedeem")).toMatch(/notice period/);
    expect(explainRevert("NoticeNotElapsed", [0n])).toMatch(/^The notice period has not ended/);
    expect(explainRevert("SomethingNew")).toBe(
      "The contract refused the transaction (SomethingNew).",
    );
  });
});

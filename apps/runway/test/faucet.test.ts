import { describe, expect, it } from "vitest";
import { faucetBody } from "../lib/faucet";

const COMPANY = {
  id: "00000000-0000-4000-8000-000000000001",
  managedWallet: "0x00000000000000000000000000000000000000aa",
};

describe("faucetBody", () => {
  it("asks for EURC only when the user chose it", () => {
    expect(faucetBody(COMPANY, { eurc: true })).toEqual({
      customerId: COMPANY.id,
      wallet: COMPANY.managedWallet,
      eurc: true,
    });
    for (const input of [undefined, null, {}, { eurc: false }, { eurc: "true" }, { eurc: 1 }]) {
      expect(faucetBody(COMPANY, input)).not.toHaveProperty("eurc");
    }
  });

  it("sends to the company's sandbox wallet when it has one", () => {
    expect(faucetBody({ id: COMPANY.id, managedWallet: null }, undefined)).toEqual({
      customerId: COMPANY.id,
    });
  });
});

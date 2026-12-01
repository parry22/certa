import { describe, expect, it } from "vitest";
import { parseMoney } from "@certa/money";
import { lockSchema, moneySchema, quoteSchema } from "./index.js";

const now = "2026-12-01T12:00:00.000Z";
const tx = `0x${"ab".repeat(32)}`;

describe("moneySchema", () => {
  it("parses minor-unit strings into exact Money", () => {
    expect(moneySchema.parse({ amount: "9180000000", currency: "EURC" })).toEqual(
      parseMoney("9180", "EURC"),
    );
  });

  it("rejects numbers and decimals on the wire", () => {
    expect(moneySchema.safeParse({ amount: 9180, currency: "EURC" }).success).toBe(false);
    expect(moneySchema.safeParse({ amount: "9180.5", currency: "EURC" }).success).toBe(false);
    expect(moneySchema.safeParse({ amount: "1", currency: "GBP" }).success).toBe(false);
  });
});

const quoteWire = {
  id: "q_1",
  customerId: "c_1",
  partnerId: null,
  pair: "USDC/EURC",
  side: "sell_base",
  notional: { amount: "10000000000", currency: "USDC" },
  counterAmount: { amount: "9180000000", currency: "EURC" },
  rate: { value: "0.918", base: "USDC", quote: "EURC" },
  fee: { amount: "30000000", currency: "USDC" },
  feeBps: 30,
  depositRequired: { amount: "500000000", currency: "USDC" },
  tenorDays: 30,
  maturityDate: "2026-12-31",
  expiresAt: now,
  nonce: "1",
  signature: "0xdeadbeef",
  status: "issued",
  createdAt: now,
};

describe("quoteSchema", () => {
  it("parses a wire quote", () => {
    const q = quoteSchema.parse(quoteWire);
    expect(q.counterAmount.minor).toBe(9_180_000_000n);
    expect(q.rate.scaled).toBe(918_000_000_000_000_000n);
  });

  it("rejects an unknown pair or a non-UTC timestamp", () => {
    expect(quoteSchema.safeParse({ ...quoteWire, pair: "USDC/JPYC" }).success).toBe(false);
    expect(
      quoteSchema.safeParse({ ...quoteWire, expiresAt: "2026-12-01T12:00:00+02:00" }).success,
    ).toBe(false);
  });
});

describe("lockSchema", () => {
  it("parses a lock and validates tx hashes", () => {
    const lock = {
      id: "l_1",
      chainId: 5042002,
      onchainId: "1",
      quoteId: "q_1",
      customerId: "c_1",
      partnerId: null,
      pair: "USDC/EURC",
      side: "sell_base",
      notional: quoteWire.notional,
      counterAmount: quoteWire.counterAmount,
      rate: quoteWire.rate,
      deposit: quoteWire.depositRequired,
      maturityDate: "2026-12-31",
      status: "active",
      createTxHash: tx,
      settleTxHash: null,
      createdAt: now,
      updatedAt: now,
    };
    expect(lockSchema.parse(lock).status).toBe("active");
    expect(lockSchema.safeParse({ ...lock, createTxHash: "0x12" }).success).toBe(false);
  });
});

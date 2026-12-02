import { describe, expect, it } from "vitest";
import { parseMoney } from "@certa/money";
import {
  cancelQuoteSchema,
  depositSchema,
  lockSchema,
  moneySchema,
  nonNegativeMoneySchema,
  quoteSchema,
  rateSchema,
  usdcMoneySchema,
} from "./index.js";

const now = "2026-12-01T12:00:00.000Z";
const tx = `0x${"ab".repeat(32)}`;
const customer = `0x${"11".repeat(20)}`;
const receiver = `0x${"22".repeat(20)}`;
const USDC_TOKEN = "0x3600000000000000000000000000000000000000";
const EURC_TOKEN = "0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a";
const MATURITY = 1_798_675_200; // 2026-12-31T00:00:00Z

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

  it("is signed; the non-negative and USDC variants are not", () => {
    expect(moneySchema.parse({ amount: "-1", currency: "USDC" }).minor).toBe(-1n);
    expect(nonNegativeMoneySchema.safeParse({ amount: "-1", currency: "USDC" }).success).toBe(
      false,
    );
    expect(nonNegativeMoneySchema.parse({ amount: "0", currency: "EURC" }).minor).toBe(0n);
    expect(usdcMoneySchema.safeParse({ amount: "-1", currency: "USDC" }).success).toBe(false);
    expect(usdcMoneySchema.safeParse({ amount: "1", currency: "EURC" }).success).toBe(false);
    expect(usdcMoneySchema.parse({ amount: "1", currency: "USDC" })).toEqual(
      parseMoney("0.000001", "USDC"),
    );
  });
});

describe("rateSchema", () => {
  it("parses a rate into exact fixed point", () => {
    expect(rateSchema.parse({ value: "0.918", base: "USDC", quote: "EURC" }).scaled).toBe(
      918_000_000_000_000_000n,
    );
  });

  it("returns success: false instead of throwing for bad rates", () => {
    for (const value of [
      "0",
      "0.000",
      "-1",
      "abc",
      "",
      "1e3",
      "1,000.5",
      " 1",
      "0.".padEnd(25, "1"),
    ]) {
      const r = rateSchema.safeParse({ value, base: "USDC", quote: "EURC" });
      expect(r.success, value).toBe(false);
    }
  });

  it("reports the rate problem as an issue on value", () => {
    const r = rateSchema.safeParse({ value: "0", base: "USDC", quote: "EURC" });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(["value"]);
    expect(r.error?.issues[0]?.message).toMatch(/positive/);
  });

  it("rejects a rate between an asset and itself", () => {
    const r = rateSchema.safeParse({ value: "1", base: "USDC", quote: "USDC" });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(["quote"]);
  });
});

const quoteWire = {
  id: "q_1",
  customerId: "c_1",
  partnerId: null,
  pair: "USDC/EURC",
  side: "sell_base",
  customer,
  receiver,
  deliverAmount: { amount: "10000000000", currency: "USDC" },
  receiveAmount: { amount: "9180000000", currency: "EURC" },
  rate: { value: "0.918", base: "USDC", quote: "EURC" },
  deposit: { amount: "500000000", currency: "USDC" },
  maturity: MATURITY,
  usdcNotional: { amount: "10000000000", currency: "USDC" },
  fee: { amount: "30000000", currency: "USDC" },
  feeBps: 30,
  partnerMarkup: { amount: "0", currency: "USDC" },
  onchainPartnerId: `0x${"0".repeat(64)}`,
  tenorSeconds: 30 * 86400,
  expiry: 1_796_126_430,
  nonce: "1",
  signature: "0xdeadbeef",
  status: "issued",
  createdAt: now,
};

describe("quoteSchema", () => {
  it("parses a wire quote", () => {
    const q = quoteSchema.parse(quoteWire);
    expect(q.receiveAmount.minor).toBe(9_180_000_000n);
    expect(q.receiveAmount.currency).toBe("EURC");
    expect(q.usdcNotional.minor).toBe(10_000_000_000n);
    expect(q.rate.scaled).toBe(918_000_000_000_000_000n);
    expect(q.maturity).toBe(MATURITY);
    expect(q.receiver).toBe(receiver);
  });

  it("rejects an unknown pair or a non-UTC timestamp", () => {
    expect(quoteSchema.safeParse({ ...quoteWire, pair: "USDC/JPYC" }).success).toBe(false);
    expect(
      quoteSchema.safeParse({ ...quoteWire, createdAt: "2026-12-01T12:00:00+02:00" }).success,
    ).toBe(false);
  });

  it("takes maturity and expiry as unix seconds, not dates", () => {
    expect(quoteSchema.safeParse({ ...quoteWire, maturity: "2026-12-31" }).success).toBe(false);
    expect(quoteSchema.safeParse({ ...quoteWire, maturity: 1.5 }).success).toBe(false);
    expect(quoteSchema.safeParse({ ...quoteWire, expiry: -1 }).success).toBe(false);
  });

  it("rejects negative amounts and non-USDC fees or deposits", () => {
    const neg = { amount: "-1", currency: "USDC" };
    for (const k of ["deliverAmount", "usdcNotional", "fee", "deposit"]) {
      expect(quoteSchema.safeParse({ ...quoteWire, [k]: neg }).success, k).toBe(false);
    }
    const eurc = { amount: "30000000", currency: "EURC" };
    expect(quoteSchema.safeParse({ ...quoteWire, fee: eurc }).success).toBe(false);
    expect(quoteSchema.safeParse({ ...quoteWire, deposit: eurc }).success).toBe(false);
  });

  it("requires the legs to match the side", () => {
    const swapped = {
      ...quoteWire,
      deliverAmount: quoteWire.receiveAmount,
      receiveAmount: quoteWire.deliverAmount,
    };
    expect(quoteSchema.safeParse(swapped).success).toBe(false);
    expect(quoteSchema.safeParse({ ...swapped, side: "buy_base" }).success).toBe(true);
    expect(
      quoteSchema.safeParse({
        ...quoteWire,
        rate: { value: "1.0893", base: "EURC", quote: "USDC" },
      }).success,
    ).toBe(false);
  });

  it("returns success: false for a bad rate instead of throwing", () => {
    const r = quoteSchema.safeParse({
      ...quoteWire,
      rate: { value: "0", base: "USDC", quote: "EURC" },
    });
    expect(r.success).toBe(false);
  });
});

describe("cancelQuoteSchema", () => {
  it("parses a cancel quote with a USDC cost", () => {
    const c = cancelQuoteSchema.parse({
      lockId: "7",
      cost: { amount: "1250000", currency: "USDC" },
      expiry: 1_796_126_430,
      nonce: "3",
      signature: "0xdeadbeef",
    });
    expect(c.cost.minor).toBe(1_250_000n);
  });

  it("rejects a negative or non-USDC cost", () => {
    const base = { lockId: "7", expiry: 1, nonce: "3", signature: "0xdeadbeef" };
    expect(
      cancelQuoteSchema.safeParse({ ...base, cost: { amount: "-1", currency: "USDC" } }).success,
    ).toBe(false);
    expect(
      cancelQuoteSchema.safeParse({ ...base, cost: { amount: "1", currency: "EURC" } }).success,
    ).toBe(false);
  });
});

const lockWire = {
  id: "l_1",
  chainId: 5042002,
  onchainId: "1",
  quoteId: "q_1",
  customerId: "c_1",
  partnerId: null,
  pair: "USDC/EURC",
  side: "sell_base",
  customer,
  receiver,
  deliverAmount: quoteWire.deliverAmount,
  receiveAmount: quoteWire.receiveAmount,
  rate: quoteWire.rate,
  deposit: quoteWire.deposit,
  maturity: MATURITY,
  deliverToken: USDC_TOKEN,
  receiveToken: EURC_TOKEN,
  usdcNotional: quoteWire.usdcNotional,
  reserve: { amount: "2000000000", currency: "USDC" },
  status: "active",
  onchainCreatedAt: 1_796_126_400,
  createTxHash: tx,
  settleTxHash: null,
  createdAt: now,
  updatedAt: now,
};

describe("lockSchema", () => {
  it("parses a lock and validates tx hashes", () => {
    const lock = lockSchema.parse(lockWire);
    expect(lock.status).toBe("active");
    expect(lock.reserve.minor).toBe(2_000_000_000n);
    expect(lock.deliverToken).toBe(USDC_TOKEN);
    expect(lockSchema.safeParse({ ...lockWire, createTxHash: "0x12" }).success).toBe(false);
  });

  it("requires every Types.sol Lock field", () => {
    for (const k of [
      "receiver",
      "deliverToken",
      "receiveToken",
      "usdcNotional",
      "reserve",
      "onchainCreatedAt",
      "maturity",
    ]) {
      const rest: Record<string, unknown> = { ...lockWire };
      delete rest[k];
      expect(lockSchema.safeParse(rest).success, k).toBe(false);
    }
  });

  it("rejects a negative reserve or deposit", () => {
    const neg = { amount: "-1", currency: "USDC" };
    expect(lockSchema.safeParse({ ...lockWire, reserve: neg }).success).toBe(false);
    expect(lockSchema.safeParse({ ...lockWire, deposit: neg }).success).toBe(false);
  });
});

describe("depositSchema", () => {
  it("holds a non-negative USDC amount", () => {
    const d = { id: "d_1", lockId: "l_1", status: "held", txHash: tx, createdAt: now };
    expect(
      depositSchema.safeParse({ ...d, amount: { amount: "500000000", currency: "USDC" } }).success,
    ).toBe(true);
    expect(
      depositSchema.safeParse({ ...d, amount: { amount: "-5", currency: "USDC" } }).success,
    ).toBe(false);
    expect(
      depositSchema.safeParse({ ...d, amount: { amount: "5", currency: "EURC" } }).success,
    ).toBe(false);
  });
});

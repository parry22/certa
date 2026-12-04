import { describe, expect, it } from "vitest";
import { exposure, nonZero, type ExposureLock } from "../lib/exposure";

const lock = (p: Partial<ExposureLock> & { id: string }): ExposureLock & { id: string } => ({
  side: "sell_base",
  status: "active",
  maturity: "2027-01-25T09:00:00.000Z",
  deliverAmount: "1000000000",
  receiveAmount: "918000000",
  deposit: "50000000",
  ...p,
});

const NOW = Date.parse("2026-12-04T12:00:00.000Z");

describe("exposure", () => {
  it("keeps what you deliver apart from what you receive, per token", () => {
    const e = exposure(
      [
        // Deliver 1,000 USDC, receive 918 EURC.
        lock({ id: "a" }),
        // Deliver 500 EURC, receive 545 USDC.
        lock({
          id: "b",
          side: "buy_base",
          deliverAmount: "500000000",
          receiveAmount: "545000000",
          deposit: "27250000",
        }),
      ],
      NOW,
    );
    expect(e.deliver).toEqual({ USDC: 1_000_000_000n, EURC: 500_000_000n });
    expect(e.receive).toEqual({ USDC: 545_000_000n, EURC: 918_000_000n });
    expect(e.deposits).toBe(77_250_000n);
  });

  it("groups by UTC maturity month in order, summing open locks only", () => {
    const e = exposure(
      [
        lock({ id: "feb", maturity: "2027-02-25T09:00:00.000Z" }),
        lock({ id: "jan-settled", status: "settled" }),
        lock({ id: "jan", maturity: "2027-01-31T23:30:00.000Z", status: "pending" }),
        // Already 1 Feb in Paris, still January in UTC.
        lock({ id: "jan-late", maturity: "2027-01-31T23:59:59.000Z", deliverAmount: "1" }),
      ],
      NOW,
    );
    expect(e.months.map((m) => [m.label, m.locks.map((l) => l.id)])).toEqual([
      ["Jan 2027", ["jan-settled", "jan", "jan-late"]],
      ["Feb 2027", ["feb"]],
    ]);
    expect(e.months[0]!.deliver.USDC).toBe(1_000_000_001n);
    expect(e.months[0]!.receive.EURC).toBe(1_836_000_000n);
    expect(e.deliver.USDC).toBe(2_000_000_001n);
    expect(e.deposits).toBe(150_000_000n);
  });

  it("names the next open maturity after now, never a closed or past one", () => {
    const e = exposure(
      [
        lock({ id: "past", maturity: "2026-12-01T00:00:00.000Z" }),
        lock({ id: "cancelled", maturity: "2026-12-10T00:00:00.000Z", status: "cancelled" }),
        lock({ id: "soon", maturity: "2026-12-20T00:00:00.000Z" }),
      ],
      NOW,
    );
    expect(e.next?.id).toBe("soon");
    expect(exposure([], NOW).next).toBeNull();
  });

  it("is exact on amounts beyond float precision", () => {
    const big = "90071992547409930"; // over 2^53
    const e = exposure([lock({ id: "x", deliverAmount: big }), lock({ id: "y" })], NOW);
    expect(e.deliver.USDC).toBe(90_071_992_547_409_930n + 1_000_000_000n);
  });
});

describe("nonZero", () => {
  it("lists the tokens with an amount, or a zero USDC", () => {
    expect(nonZero({ USDC: 0n, EURC: 5n })).toEqual([{ token: "EURC", minor: 5n }]);
    expect(nonZero({ USDC: 1n, EURC: 5n }).map((x) => x.token)).toEqual(["USDC", "EURC"]);
    expect(nonZero({ USDC: 0n, EURC: 0n })).toEqual([{ token: "USDC", minor: 0n }]);
  });
});

/**
 * The day's P&L baseline survives a restart: it is stored (PnlDayStore) and loaded at start,
 * and a process that was down across midnight starts the new day from the stored close of the
 * previous day.
 */
import { describe, expect, it } from "vitest";
import type { FxVenue } from "@certa/adapters";
import type { Pair } from "@certa/types";
import { lockMark, PnlTracker, type VenueTotals } from "./pnl.js";
import { MemoryPnlDayStore } from "./stores.js";
import { lock, MID0, PAIR, USDC } from "./testing.js";

/** A venue whose account totals the test sets directly. */
class TotalsVenue {
  readonly name = "alpha";
  totals: VenueTotals = { trading: 0n, fees: 0n, funding: 0n };
  async getAccount() {
    return {
      unrealisedPnlMinor: 0n,
      totals: {
        realisedPnlMinor: this.totals.trading,
        feesMinor: this.totals.fees,
        fundingMinor: this.totals.funding,
      },
    };
  }
}

const at = (iso: string) => new Date(iso);
const mids = (mid: bigint) => new Map<Pair, bigint>([[PAIR, mid]]);
/** USDC up `pct` percent against EURC. */
const up = (pct: bigint) => (MID0 * (100n + pct)) / 100n;

function setup(opts: { venuesDurable?: boolean } = {}) {
  const store = new MemoryPnlDayStore();
  const venue = new TotalsVenue();
  /** A new process: a fresh tracker on the same store and venue. */
  const start = () =>
    new PnlTracker([venue as unknown as FxVenue], { store, checkpointMs: 0, ...opts });
  return { store, venue, start };
}

describe("P&L day baseline across restarts", () => {
  it("keeps the day's baseline when the process restarts within the day", async () => {
    const t = setup();
    const open = lock("sell_base", 500_000n, at("2026-03-01T10:00:00Z"));
    const closes = lock("sell_base", 200_000n, at("2026-03-01T10:00:00Z"));
    const a = t.start();
    expect((await a.update(at("2026-03-02T09:00:00Z"), [open, closes], mids(MID0))).pnl).toBe(0n);
    // USDC up 2%: both unhedged locks gain; then one closes and the venue books a small loss.
    const before = await a.update(at("2026-03-02T11:00:00Z"), [open, closes], mids(up(2n)));
    t.venue.totals = { trading: -150n * USDC, fees: -10n * USDC, funding: 0n };
    const last = await a.update(at("2026-03-02T12:00:00Z"), [open], mids(up(2n)));
    expect(before.pnl).toBe(lockMark(open, up(2n)) + lockMark(closes, up(2n)));
    expect(last.pnl).toBe(before.pnl - 160n * USDC);

    // Restart at 14:00: the baseline is the 09:00 one, and the closed lock keeps its last mark.
    const b = t.start();
    const r = await b.update(at("2026-03-02T14:00:00Z"), [open], mids(up(2n)));
    expect(r.pnl).toBe(last.pnl);
    expect(r.finished).toBeNull();
    expect(b.current()).toMatchObject({ day: "2026-03-02", basis: "first_snapshot" });
    expect(t.store.days()).toEqual(["2026-03-02"]);
  });

  it("counts a lock's fee once across a restart", async () => {
    const t = setup();
    const a = t.start();
    await a.update(at("2026-03-02T09:00:00Z"), [], mids(MID0));
    const l = lock("buy_base", 100_000n, at("2026-03-02T10:00:00Z"));
    const first = await a.update(at("2026-03-02T10:00:10Z"), [l], mids(MID0));
    expect(first.pnl).toBe(l.fee + lockMark(l, MID0));
    const b = t.start();
    expect((await b.update(at("2026-03-02T10:30:00Z"), [l], mids(MID0))).pnl).toBe(first.pnl);
  });

  it("starts a new day from the stored close of the previous day after a restart across midnight", async () => {
    const t = setup();
    const l = lock("sell_base", 500_000n, at("2026-03-01T10:00:00Z"));
    const a = t.start();
    await a.update(at("2026-03-02T22:00:00Z"), [l], mids(MID0));
    t.venue.totals = { trading: 40n * USDC, fees: -5n * USDC, funding: -1n * USDC };
    await a.update(at("2026-03-02T23:00:00Z"), [l], mids(up(2n))); // the last close stored

    // Down from 23:00 to 01:00. The move since the 23:00 close is today's P&L; the move before
    // it was yesterday's. Venue totals carry on from where they were.
    t.venue.totals = { trading: 70n * USDC, fees: -5n * USDC, funding: -1n * USDC };
    const b = t.start();
    const r = await b.update(at("2026-03-03T01:00:00Z"), [l], mids(up(3n)));
    expect(b.current()).toMatchObject({ day: "2026-03-03", basis: "previous_close" });
    expect(r.pnl).toBe(lockMark(l, up(3n)) - lockMark(l, up(2n)) + 30n * USDC);
    // Yesterday's ledger day is closed with what was stored.
    expect(r.finished).toEqual({
      day: "2026-03-02",
      venues: { trading: 40n * USDC, fees: -5n * USDC, funding: -1n * USDC },
    });
    expect(t.store.days()).toEqual(["2026-03-02", "2026-03-03"]);
  });

  it("starts from the first snapshot when the last stored close is older than yesterday", async () => {
    const t = setup();
    const l = lock("sell_base", 500_000n, at("2026-03-01T10:00:00Z"));
    await t.start().update(at("2026-03-02T22:00:00Z"), [l], mids(MID0));
    const b = t.start();
    const r = await b.update(at("2026-03-05T08:00:00Z"), [l], mids(up(5n)));
    expect(b.current()).toMatchObject({ day: "2026-03-05", basis: "first_snapshot" });
    expect(r.pnl).toBe(0n);
    expect(r.finished?.day).toBe("2026-03-02");
  });

  it("stores the close at midnight while running, so a restart just after keeps the new day", async () => {
    const t = setup();
    const l = lock("sell_base", 500_000n, at("2026-03-01T10:00:00Z"));
    const a = t.start();
    await a.update(at("2026-03-02T23:59:50Z"), [l], mids(MID0));
    const mid = await a.update(at("2026-03-03T00:00:00Z"), [l], mids(up(1n)));
    expect(mid.finished?.day).toBe("2026-03-02");
    expect(mid.pnl).toBe(lockMark(l, up(1n)));
    const b = t.start();
    const r = await b.update(at("2026-03-03T00:05:00Z"), [l], mids(up(1n)));
    expect(r.pnl).toBe(mid.pnl);
    expect(r.finished).toBeNull(); // the ledger day was closed once, by the first process
  });

  it("writes one start per day when two processes track the same day", async () => {
    const t = setup();
    const l = lock("sell_base", 500_000n, at("2026-03-01T10:00:00Z"));
    // Both start at once and both try to write the day's start; one write wins and the other
    // process adopts it, so both measure from one baseline.
    const [ra, rb] = await Promise.all([
      t.start().update(at("2026-03-02T09:00:00Z"), [l], mids(MID0)),
      t.start().update(at("2026-03-02T09:00:05Z"), [l], mids(up(1n))),
    ]);
    expect(t.store.attempts).toBe(2);
    expect(t.store.writes).toBe(1);
    expect(t.store.days()).toEqual(["2026-03-02"]);
    expect(rb.pnl - ra.pnl).toBe(lockMark(l, up(1n)) - lockMark(l, MID0));
    // A third process started later adopts the same day.
    const c = await t.start().update(at("2026-03-02T09:30:00Z"), [l], mids(up(1n)));
    expect(c.pnl).toBe(rb.pnl);
    expect(t.store.writes).toBe(1);
  });

  it("does not take a mock venue's reset totals for a loss", async () => {
    const t = setup({ venuesDurable: false });
    const a = t.start();
    await a.update(at("2026-03-02T09:00:00Z"), [], mids(MID0));
    t.venue.totals = { trading: 80n * USDC, fees: -20n * USDC, funding: 0n };
    const before = await a.update(at("2026-03-02T10:00:00Z"), [], mids(MID0));
    expect(before.pnl).toBe(60n * USDC);
    // A mock venue lives in process memory: after a restart its totals start again from zero.
    t.venue.totals = { trading: 0n, fees: 0n, funding: 0n };
    const b = t.start();
    expect((await b.update(at("2026-03-02T10:01:00Z"), [], mids(MID0))).pnl).toBe(60n * USDC);
  });
});

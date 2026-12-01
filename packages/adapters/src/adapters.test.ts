import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { formatRate, parseMoney, parseRate } from "@certa/money";
import {
  AdapterNotConfiguredError,
  AdapterUnavailableError,
  MockKyb,
  MockYieldSource,
  SimClock,
  adapterKind,
  createAdapters,
  parseStep,
  type FxVenue,
} from "./index.js";

const env = { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" };
const PAIR = "USDC/EURC" as const;

describe("scenario parser", () => {
  it("parses the brief's example form", () => {
    expect(parseStep("USDC/EURC +3% at minute 5")).toEqual({
      atMs: 300_000,
      kind: "move",
      pair: PAIR,
      bps: 300,
    });
    expect(parseStep("USDC/EURC -1.5% at second 30")).toEqual({
      atMs: 30_000,
      kind: "move",
      pair: PAIR,
      bps: -150,
    });
    expect(parseStep("feed chainlink stale at minute 2")).toEqual({
      atMs: 120_000,
      kind: "feedStale",
      source: "chainlink",
    });
    expect(parseStep("venue down at minute 3 for 60 seconds")).toEqual({
      atMs: 180_000,
      kind: "venueDown",
      durationMs: 60_000,
    });
  });

  it("rejects unknown pairs and junk", () => {
    expect(() => parseStep("USDC/JPYC +1% at minute 1")).toThrow(/pair/);
    expect(() => parseStep("rates go up")).toThrow(/parse/);
  });
});

describe("mock price feeds", () => {
  it("move the rate exactly on schedule", async () => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), { clock, scenario: ["USDC/EURC +3% at minute 5"] });
    const feed = a.priceFeeds[0]!;
    expect(formatRate((await feed.getPrice(PAIR)).rate)).toBe("0.918");
    clock.advanceMinutes(4);
    expect(formatRate((await feed.getPrice(PAIR)).rate)).toBe("0.918");
    clock.advanceMinutes(1);
    expect(formatRate((await feed.getPrice(PAIR)).rate)).toBe("0.94554");
  });

  it("freeze timestamp and price when stale", async () => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), {
      clock,
      scenario: ["feed chainlink stale at minute 1", "USDC/EURC +1% at minute 2"],
    });
    const [chainlink, stablefx] = a.priceFeeds;
    clock.advanceMinutes(3);
    const stale = await chainlink!.getPrice(PAIR);
    const live = await stablefx!.getPrice(PAIR);
    expect(clock.now().getTime() - stale.updatedAt.getTime()).toBe(120_000);
    expect(formatRate(stale.rate)).toBe("0.918");
    expect(formatRate(live.rate)).toBe("0.92718");
  });

  it("let two sources disagree", async () => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), {
      clock,
      scenario: ["feed stablefx skew +0.2% at minute 0"],
    });
    const [c, s] = await Promise.all(a.priceFeeds.map((f) => f.getPrice(PAIR)));
    expect(s!.rate.scaled > c!.rate.scaled).toBe(true);
  });

  it("are deterministic", async () => {
    const run = async () => {
      const clock = new SimClock();
      const a = createAdapters(loadConfig(env), {
        clock,
        scenario: ["USDC/EURC -2% at minute 1", "USDC/EURC +0.5% at minute 2"],
      });
      clock.advanceMinutes(3);
      return (await a.priceFeeds[0]!.getPrice(PAIR)).rate.scaled;
    };
    expect(await run()).toBe(await run());
  });
});

describe("mock venue", () => {
  const setup = (scenario: string[] = []) => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), { clock, scenario });
    return { clock, venue: a.fxVenue as FxVenue };
  };

  it("fills orders, tracks position and charges fees from margin", async () => {
    const { venue } = setup();
    await venue.addMargin(parseMoney("1000", "USDC"));
    const order = await venue.placeOrder({
      pair: PAIR,
      side: "sell",
      size: parseMoney("10000", "USDC"),
    });
    expect(order.status).toBe("filled");
    expect(order.fee).toEqual(parseMoney("2", "USDC"));
    expect((await venue.getPosition(PAIR)).sizeMinor).toBe(-10_000_000_000n);
    expect(await venue.getMargin()).toEqual(parseMoney("998", "USDC"));
  });

  it("fails orders beyond depth or past the limit", async () => {
    const { venue } = setup();
    expect(
      (await venue.placeOrder({ pair: PAIR, side: "buy", size: parseMoney("3000000", "USDC") }))
        .status,
    ).toBe("failed");
    const limit = parseRate("0.9", "USDC", "EURC");
    expect(
      (
        await venue.placeOrder({
          pair: PAIR,
          side: "buy",
          size: parseMoney("1", "USDC"),
          limitRate: limit,
        })
      ).status,
    ).toBe("failed");
  });

  it("goes down and comes back on schedule", async () => {
    const { clock, venue } = setup(["venue down at minute 1 for 60 seconds"]);
    clock.advanceMinutes(1);
    await expect(venue.getMargin()).rejects.toThrow(AdapterUnavailableError);
    clock.advance(60_000);
    await expect(venue.getMargin()).resolves.toBeDefined();
  });
});

describe("mock KYB, screening, email, yield", () => {
  it("KYB approves after the delay and rejects flagged companies", async () => {
    const clock = new SimClock();
    const kyb = new MockKyb(clock, 60_000);
    const ok = await kyb.startCheck({ customerId: "c1", company: "Acme", country: "DE" });
    const bad = await kyb.startCheck({ customerId: "c2", company: "REJECT Ltd", country: "DE" });
    expect((await kyb.getCase(ok.caseId)).status).toBe("kyb_pending");
    clock.advance(60_000);
    expect((await kyb.getCase(ok.caseId)).status).toBe("approved");
    expect((await kyb.getCase(bad.caseId)).status).toBe("rejected");
  });

  it("yield accrues exactly with the clock", async () => {
    const clock = new SimClock();
    const y = new MockYieldSource(clock, 500);
    await y.deposit(parseMoney("100000", "USDC"));
    clock.advance(365 * 24 * 3_600_000);
    expect(await y.balance()).toEqual(parseMoney("105000", "USDC"));
  });

  it("email mock records the outbox", async () => {
    const a = createAdapters(loadConfig(env));
    await a.email.send({ to: "ops@example.com", subject: "Hi", text: "Body" });
    expect((a.email as unknown as { outbox: unknown[] }).outbox).toHaveLength(1);
  });
});

describe("registry", () => {
  it("builds all mocks by default", () => {
    const a = createAdapters(loadConfig(env));
    for (const x of [
      ...a.priceFeeds,
      a.fxVenue,
      a.kyb,
      a.walletScreening,
      a.email,
      a.yieldSource,
    ]) {
      expect(adapterKind(x)).toBe("mock");
    }
  });

  it("switches one adapter to real by config alone", async () => {
    const a = createAdapters(loadConfig({ ...env, CERTA_ADAPTER_FX_VENUE: "real" }));
    expect(adapterKind(a.fxVenue)).toBe("stub");
    expect(adapterKind(a.kyb)).toBe("mock");
    expect(() => a.fxVenue.getMargin()).toThrow(AdapterNotConfiguredError);
  });

  it("uses a registered real factory when one exists", () => {
    const fake = { name: "fake-real" } as unknown as FxVenue;
    const a = createAdapters(loadConfig({ ...env, CERTA_ADAPTER_FX_VENUE: "real" }), {
      real: { fxVenue: () => fake },
    });
    expect(a.fxVenue).toBe(fake);
    expect(adapterKind(a.fxVenue)).toBe("real");
  });

  it("switches every adapter to real by config alone", () => {
    const realEnv = Object.fromEntries(
      ["PRICE_FEED", "FX_VENUE", "KYB", "WALLET_SCREENING", "EMAIL", "YIELD_SOURCE"].map((k) => [
        `CERTA_ADAPTER_${k}`,
        "real",
      ]),
    );
    const a = createAdapters(loadConfig({ ...env, ...realEnv }));
    for (const x of [
      ...a.priceFeeds,
      a.fxVenue,
      a.kyb,
      a.walletScreening,
      a.email,
      a.yieldSource,
    ]) {
      expect(adapterKind(x)).toBe("stub");
    }
  });
});
